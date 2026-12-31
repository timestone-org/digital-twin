"""提供报告模板试算的服务入口与外部来源取数编排。"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Mapping, Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from platform_server.apps.collect.services import PointSpec
from platform_server.apps.report.errors import ReportPreviewTimeout
from platform_server.apps.report.schemas.api_source import ReportApiConnection
from platform_server.apps.report.schemas.preview import PreviewIn, PreviewOut
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.api_source import (
    fetch_api_sources_partial,
)
from platform_server.apps.report.services.collect_source import (
    CollectPorts,
    fetch_collect_source,
    load_collect_specs,
)
from platform_server.apps.report.services.document import validate_template
from platform_server.apps.report.services.metrics import PreviewContext
from platform_server.apps.report.services.preview import (
    invalid_preview,
    preview,
)
from platform_server.apps.report.services.template_service import (
    require_template,
)

PREVIEW_BUDGET_S = 20  # 模板试算整体超时预算（秒）
type ConnectionLoader = Callable[
    [AsyncSession], Awaitable[Sequence[ReportApiConnection]]
]


async def preview_template(
    session: AsyncSession,
    template_id: uuid.UUID,
    payload: PreviewIn,
    timezone: str,
    connections: Sequence[ReportApiConnection] = (),
    collect_ports: CollectPorts | None = None,
    *,
    load_connections: ConnectionLoader | None = None,
) -> PreviewOut:
    """在时限预算内执行报告模板试算。

    Args: session, template_id, payload, timezone, connections, collect_ports,
        load_connections。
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
                load_connections=load_connections,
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
    *,
    load_connections: ConnectionLoader | None = None,
) -> PreviewOut:
    """加载模板与数据源元数据并执行试算。

    Args: session, template_id, payload, timezone, connections, collect_ports,
        load_connections。
    """
    row = await require_template(session, template_id)
    body = payload.draft or TemplateBody.model_validate(row.body_json)
    if payload.granularity:
        body.granularity = payload.granularity
    context = PreviewContext(
        template=body, period=payload.period, timezone=timezone
    )
    checked = validate_template(body)
    if not checked.is_valid:
        return invalid_preview(context, checked)
    active_connections = (
        await load_connections(session)
        if body.api_sources and load_connections is not None
        else connections
    )
    specs = (
        await load_collect_specs(session, body.collect_sources)
        if body.collect_sources
        else {}
    )
    await session.commit()
    await _fetch_each(context, active_connections)
    await _fetch_collect_each(context, specs, collect_ports)
    return await preview(session, context, checked=checked)


async def _fetch_each(
    context: PreviewContext, connections: Sequence[ReportApiConnection]
) -> None:
    """获取所有 API 数据来源并隔离单个来源的失败。

    Args: context, connections。
    """
    if not context.template.api_sources:
        return
    data, errors = await fetch_api_sources_partial(
        context.template.api_sources,
        connections,
        context.period,
        context.template.granularity,
        context.timezone,
    )
    context.api_data.update(data)
    context.api_errors.update(errors)


async def _fetch_collect_each(
    context: PreviewContext,
    specs: Mapping[str, PointSpec],
    ports: CollectPorts,
) -> None:
    """获取所有采集数据来源并隔离单个来源的失败。

    Args: context, specs, ports。
    """
    if not context.template.collect_sources:
        return
    for source in context.template.collect_sources:
        key = f"collect:{source.code}"
        try:
            context.collect_data[key] = await fetch_collect_source(
                source,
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
