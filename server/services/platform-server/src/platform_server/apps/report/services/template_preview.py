"""模板试算的服务入口。"""

import asyncio
import uuid
from collections.abc import Mapping, Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from platform_server.apps.collect.services import PointSpec
from platform_server.apps.report.errors import ReportPreviewTimeout
from platform_server.apps.report.schemas.api_source import ReportApiConnection
from platform_server.apps.report.schemas.preview import PreviewIn, PreviewOut
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.api_request import TOTAL_TIMEOUT_S
from platform_server.apps.report.services.api_source import fetch_api_sources
from platform_server.apps.report.services.collect_source import (
    CollectPorts,
    fetch_collect_sources,
    load_collect_specs,
)
from platform_server.apps.report.services.document import validate_template
from platform_server.apps.report.services.metrics import PreviewContext
from platform_server.apps.report.services.preview import preview
from platform_server.apps.report.services.template_service import (
    require_template,
)

PREVIEW_BUDGET_S = 20


async def preview_template(
    session: AsyncSession,
    template_id: uuid.UUID,
    payload: PreviewIn,
    timezone: str,
    connections: Sequence[ReportApiConnection] = (),
    collect_ports: CollectPorts | None = None,
) -> PreviewOut:
    """试算模板。

    Args: session, template_id, payload, timezone, connections, collect_ports。
    """
    ports = collect_ports or CollectPorts()
    try:
        async with asyncio.timeout(PREVIEW_BUDGET_S):
            return await _preview(
                session,
                template_id,
                payload,
                timezone,
                connections,
                ports,
            )
    except TimeoutError as error:
        raise ReportPreviewTimeout(
            "试算超过时限，请缩小时间窗或减少指标"
        ) from error


async def _preview(
    session: AsyncSession,
    template_id: uuid.UUID,
    payload: PreviewIn,
    timezone: str,
    connections: Sequence[ReportApiConnection],
    collect_ports: CollectPorts,
) -> PreviewOut:
    row = await require_template(session, template_id)
    body = payload.draft or TemplateBody.model_validate(row.body_json)
    if payload.granularity:
        body.granularity = payload.granularity
    specs = (
        await load_collect_specs(session, body.collect_sources)
        if body.collect_sources
        else {}
    )
    await session.commit()
    context = PreviewContext(
        template=body, period=payload.period, timezone=timezone
    )
    if validate_template(body).is_valid:
        await _fetch_each(context, connections)
        await _fetch_collect_each(context, specs, collect_ports)
    return await preview(session, context)


async def _fetch_each(
    context: PreviewContext, connections: Sequence[ReportApiConnection]
) -> None:
    """并发拉取各 API 来源，单个失败记录到对应来源，其余照常试算。

    Args: context, connections。
    """
    if not context.template.api_sources:
        return
    loop = asyncio.get_running_loop()
    deadline = loop.time() + TOTAL_TIMEOUT_S

    async def _one(source_idx: int) -> None:
        source = context.template.api_sources[source_idx]
        key = f"api:{source.code}"
        try:
            async with asyncio.timeout_at(deadline):
                found = await fetch_api_sources(
                    [source],
                    connections,
                    context.period,
                    context.template.granularity,
                    context.timezone,
                )
        except TimeoutError:
            context.api_errors[key] = (
                f"数据来源「{source.name}」：API 取数超时，请稍后重试"
            )
        except AppError as error:
            context.api_errors[key] = error.message
        else:
            context.api_data.update(found)

    await asyncio.gather(
        *(_one(index) for index in range(len(context.template.api_sources)))
    )


async def _fetch_collect_each(
    context: PreviewContext,
    specs: Mapping[str, PointSpec],
    ports: CollectPorts,
) -> None:
    """在主库事务外逐个读取采集实时快照或归档历史，失败隔离到对应来源。

    Args: context, specs, ports。
    """
    if not context.template.collect_sources:
        return
    for source in context.template.collect_sources:
        key = f"collect:{source.code}"
        try:
            found = await fetch_collect_sources(
                [source],
                specs,
                ports,
                context.period,
                context.template.granularity,
                context.timezone,
            )
        except (AppError, ValueError) as error:
            context.collect_errors[key] = (
                error.message if isinstance(error, AppError) else str(error)
            )
        else:
            context.collect_data.update(found)
