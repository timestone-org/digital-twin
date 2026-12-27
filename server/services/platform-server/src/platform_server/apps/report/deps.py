"""报告操作的权限与调用上下文。"""

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.stream import StreamLike
from platform_server.apps.report.catalog import (
    REPORT_MANAGE,
    REPORT_RENDER,
    REPORT_SCHEDULE,
)
from platform_server.apps.report.services.render_service import RenderContext
from platform_server.container import Container
from platform_server.deps import (
    WriteGate,
    get_container,
    get_idempotency_key,
    get_object_store,
    get_session,
    get_stream,
    require,
)


@dataclass(frozen=True)
class ImportContext:
    """报告 Word 导入上下文。"""

    store: ObjectStore
    render: RenderContext


def manage_write_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(REPORT_MANAGE))],
    key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构建报告管理幂等写操作依赖上下文。

    Args: container, caller, key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=key,
        caller=caller,
        receipt_session=session,
    )


def import_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(REPORT_MANAGE))],
    key: Annotated[str | None, Depends(get_idempotency_key)],
    store: Annotated[ObjectStore, Depends(get_object_store)],
    stream: Annotated[StreamLike, Depends(get_stream)],
) -> ImportContext:
    """构建报告 Word 导入依赖上下文。

    Args: container, caller, key, store, stream。
    """
    return ImportContext(
        store=store,
        render=RenderContext(
            actor=str(caller.user_id),
            stream=stream,
            timezone=container.settings.dataset_bucket_timezone,
            idempotency_key=key,
        ),
    )


def schedule_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(REPORT_SCHEDULE))],
    key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构建报告定时调度依赖上下文。Args: container, caller, key, session。"""
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=key,
        caller=caller,
        receipt_session=session,
    )


def render_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(REPORT_RENDER))],
    key: Annotated[str | None, Depends(get_idempotency_key)],
    stream: Annotated[StreamLike, Depends(get_stream)],
) -> RenderContext:
    """构建报告生成调用上下文。Args: container, caller, key, stream。"""
    return RenderContext(
        actor=str(caller.user_id),
        stream=stream,
        timezone=container.settings.dataset_bucket_timezone,
        idempotency_key=key,
    )
