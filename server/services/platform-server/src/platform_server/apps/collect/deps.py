"""提供采集配置面的 FastAPI 依赖注入组件。"""

from collections.abc import Callable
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
    "CertificateIssueContext",
    "DeleteManageContext",
    "ManageBusContext",
    "ManageContext",
    "WriteContext",
    "get_caller",
    "get_certificate_issue_context",
    "get_container",
    "get_delete_manage_context",
    "get_idempotency_key",
    "get_manage_bus_context",
    "get_manage_context",
    "get_operate_context",
    "get_point_query_context",
    "get_session",
    "get_source_context",
    "get_update_manage_context",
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


def require_idempotency_key(message: str) -> Callable[[str | None], str]:
    """构造校验必填幂等键的依赖工厂。

    Args: message。
    """

    def _require(
        idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    ) -> str:
        """校验并返回已规整的必填幂等键。Args: idempotency_key。"""
        if idempotency_key is None:
            raise IdempotencyKeyRequired(message)
        return idempotency_key

    return _require


# 证书操作必填幂等键依赖
_require_certificate_idempotency_key = require_idempotency_key(
    "证书操作必须提供 Idempotency-Key"
)
# 下发写值必填幂等键依赖
_require_write_idempotency_key = require_idempotency_key(
    "下发写值必须带 Idempotency-Key 请求头"
)


@dataclass(frozen=True)
class ManageBusContext:
    """封装仅经命令总线执行的采集管理请求上下文。"""

    bus: CommandBus
    caller: CallerContext


@dataclass(frozen=True)
class CertificateIssueContext(WriteGate):
    """封装客户端证书签发与更换所需的幂等命令总线上下文。"""

    bus: CommandBus


@dataclass(frozen=True)
class ManageContext:
    """封装非幂等采集配置更新所需的请求上下文。"""

    bus: CommandBus
    plans: PlanNotifier
    audit_actor: AuditActor


@dataclass(frozen=True)
class DeleteManageContext:
    """封装采集配置删除及分库向量清理所需的请求上下文。"""

    plans: PlanNotifier
    audit_actor: AuditActor
    vector_session: AsyncSession | None = None
    vector_client: AsyncMilvusClient | None = None


@dataclass(frozen=True)
class WriteContext(WriteGate):
    """封装一次采集写请求所需的上下文依赖。"""

    bus: CommandBus
    plans: PlanNotifier
    audit_actor: AuditActor


def _audit_actor(caller: CallerContext, request: Request) -> AuditActor:
    """绑定调用者日志上下文并构造审计操作者。

    Args: caller, request。
    """
    bind_log_context(user_id=str(caller.user_id))
    return AuditActor(
        id=caller.user_id,
        source_ip=request.client.host if request.client else None,
        trace_id=current_log_context().trace_id or "",
    )


def _write_context(
    container: Container,
    caller: CallerContext,
    idempotency_key: str | None,
    request: Request,
) -> WriteContext:
    """构建采集写请求上下文。

    Args: container, caller, idempotency_key, request。
    """
    return WriteContext(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        bus=container.command_bus,
        plans=container.plan_notifier,
        audit_actor=_audit_actor(caller, request),
    )


async def get_manage_bus_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_MANAGE))],
) -> ManageBusContext:
    """提供仅经命令总线执行的采集管理上下文。

    Args: container, caller。
    """
    bind_log_context(user_id=str(caller.user_id))
    return ManageBusContext(bus=container.command_bus, caller=caller)


async def get_certificate_issue_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_MANAGE))],
    idempotency_key: Annotated[
        str, Depends(_require_certificate_idempotency_key)
    ],
) -> CertificateIssueContext:
    """提供客户端证书签发与更换所需的幂等命令总线上下文。

    Args: container, caller, idempotency_key。
    """
    bind_log_context(user_id=str(caller.user_id))
    return CertificateIssueContext(
        idempotency=replace(
            container.idempotency, should_reserve_full_window=True
        ),
        idempotency_key=idempotency_key,
        caller=caller,
        bus=container.command_bus,
    )


async def get_manage_context(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteContext:
    """提供支持幂等回执的数据源与点位创建导入写上下文。

    Args: request, container, caller, idempotency_key, session。
    """
    return replace(
        _write_context(container, caller, idempotency_key, request),
        receipt_session=session,
    )


async def get_update_manage_context(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_MANAGE))],
) -> ManageContext:
    """提供非幂等数据源与点位更新所需的管理上下文。

    Args: request, container, caller。
    """
    return ManageContext(
        bus=container.command_bus,
        plans=container.plan_notifier,
        audit_actor=_audit_actor(caller, request),
    )


async def get_delete_manage_context(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_MANAGE))],
    vector_session: Annotated[AsyncSession, Depends(get_vector_session)],
) -> DeleteManageContext:
    """提供数据源与点位删除及向量清理所需的管理上下文。

    Args: request, container, caller, vector_session。
    """
    return DeleteManageContext(
        plans=container.plan_notifier,
        audit_actor=_audit_actor(caller, request),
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
    idempotency_key: Annotated[str, Depends(_require_write_idempotency_key)],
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
