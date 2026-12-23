"""提供采集配置面的 FastAPI 依赖注入组件。"""

from dataclasses import dataclass, replace
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import AsyncMilvusClient
from lib.logging import bind_log_context
from lib.logging.context import current_log_context
from platform_server.apps.collect.catalog import (
    COLLECT_MANAGE,
    COLLECT_OPERATE,
)
from platform_server.apps.collect.errors import IdempotencyKeyRequired
from platform_server.apps.collect.services import CommandBus, PlanNotifier
from platform_server.apps.collect.services.audit import AuditActor
from platform_server.apps.collect.services.point_query import PointQueryContext
from platform_server.apps.collect.services.source_service import SourceContext
from platform_server.apps.collect.services.state_source import (
    SourceStateSource,
)
from platform_server.container import Container
from platform_server.deps import (
    WriteGate,
    get_caller,
    get_container,
    get_idempotency_key,
    get_session,
    get_vector_session,
    require,
    require_service_key,
)

__all__ = [
    "WriteContext",
    "get_caller",
    "get_container",
    "get_idempotency_key",
    "get_manage_context",
    "get_operate_context",
    "get_point_query_context",
    "get_session",
    "get_source_context",
    "get_vector_session",
    "get_write_value_context",
    "require",
    "require_idempotency_key",
    "require_service_key",
]


def get_point_query_context(
    container: Annotated[Container, Depends(get_container)],
) -> PointQueryContext:
    """提供点位状态查询所需的读侧上下文。Args: container。"""
    return PointQueryContext(
        snapshots=container.snapshots,
        states=SourceStateSource(
            history=container.history, database=container.state_database
        ),
    )


def get_source_context(
    container: Annotated[Container, Depends(get_container)],
) -> SourceContext:
    """提供数据源查询与操作所需的上下文。

    Args: container。
    """
    return SourceContext(
        bus=container.command_bus,
        states=SourceStateSource(
            history=container.history, database=container.state_database
        ),
        cipher=container.credential_cipher,
        realtime=container.realtime,
    )


def require_idempotency_key(
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> str:
    """校验并返回必填的写值幂等键。

    Args: idempotency_key。
    """
    cleaned = idempotency_key.strip() if idempotency_key is not None else ""
    if not cleaned:
        raise IdempotencyKeyRequired("下发写值必须带 Idempotency-Key 请求头")
    return cleaned


@dataclass(frozen=True)
class WriteContext(WriteGate):
    """封装一次采集写请求所需的上下文依赖。"""

    bus: CommandBus
    plans: PlanNotifier
    audit_actor: AuditActor
    vector_session: AsyncSession | None = None
    vector_client: AsyncMilvusClient | None = None


def _write_context(
    container: Container,
    caller: CallerContext,
    idempotency_key: str | None,
    request: Request,
) -> WriteContext:
    """构建采集写请求上下文。

    Args: container, caller, idempotency_key, request。
    """
    bind_log_context(user_id=str(caller.user_id))
    return WriteContext(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        bus=container.command_bus,
        plans=container.plan_notifier,
        audit_actor=AuditActor(
            id=caller.user_id,
            source_ip=request.client.host if request.client else None,
            trace_id=current_log_context().trace_id or "",
        ),
    )


async def get_manage_context(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
    vector_session: Annotated[AsyncSession, Depends(get_vector_session)],
) -> WriteContext:
    """提供数据源与点位配置变更所需的写上下文。

    Args: request, container, caller, idempotency_key, session, vector_session。
    """
    return replace(
        _write_context(container, caller, idempotency_key, request),
        receipt_session=session,
        vector_session=vector_session,
        vector_client=container.vector_milvus_client,
    )


async def get_operate_context(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_OPERATE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteContext:
    """提供现场设备操作所需的写上下文。

    Args: request, container, caller, idempotency_key。
    """
    return _write_context(container, caller, idempotency_key, request)


async def get_write_value_context(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_OPERATE))],
    idempotency_key: Annotated[str, Depends(require_idempotency_key)],
) -> WriteContext:
    """提供下发写值所需的写上下文，要求携带幂等键。

    Args: request, container, caller, idempotency_key。
    """
    context = _write_context(container, caller, idempotency_key, request)
    return replace(
        context,
        idempotency=replace(
            context.idempotency, should_reserve_full_window=True
        ),
    )
