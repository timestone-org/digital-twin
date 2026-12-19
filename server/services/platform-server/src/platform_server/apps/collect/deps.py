"""采集配置面自己的依赖注入件。

组合根、事务、闸 2 与幂等键是服务级公共件，在 `platform_server.deps` 里；
本模块只补数据源出参要的旁路信息与三档写上下文。
"""

from dataclasses import dataclass, replace
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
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
    "get_write_value_context",
    "require",
    "require_idempotency_key",
    "require_service_key",
]


def get_point_query_context(
    container: Annotated[Container, Depends(get_container)],
) -> PointQueryContext:
    """点位状态查询的旁路读侧。Args: container。"""
    return PointQueryContext(
        snapshots=container.snapshots,
        states=SourceStateSource(history=container.history),
    )


def get_source_context(
    container: Annotated[Container, Depends(get_container)],
) -> SourceContext:
    """数据源出参要的旁路信息。测试用 `dependency_overrides` 换成假件。

    Args: container。
    """
    return SourceContext(
        bus=container.command_bus,
        states=SourceStateSource(history=container.history),
        cipher=container.credential_cipher,
        realtime=container.realtime,
    )


def require_idempotency_key(
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> str:
    """下发写值必须带幂等键，没带直接 400。

    ⚠ 这里比 api-contract §7 的「支持」更严：写超时按不可重试处理，调用方要
    重试就只能靠同一个幂等键，没有它这条路径根本不安全。
    Args: idempotency_key。
    """
    cleaned = idempotency_key.strip() if idempotency_key is not None else ""
    if not cleaned:
        raise IdempotencyKeyRequired("下发写值必须带 Idempotency-Key 请求头")
    return cleaned


@dataclass(frozen=True)
class WriteContext(WriteGate):
    """一次写请求要的全套：幂等键、调用者、命令总线与计划广播口。"""

    bus: CommandBus
    plans: PlanNotifier
    audit_actor: AuditActor


def _write_context(
    container: Container,
    caller: CallerContext,
    idempotency_key: str | None,
    request: Request,
) -> WriteContext:
    # ⚠ 把调用者绑进日志上下文：写值与配置变更的每条日志都要认得出是谁干的
    # （observability §7）。只在 async 依赖里调才生效——同步依赖跑在线程池，
    # 那边设的上下文传不回请求协程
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
) -> WriteContext:
    """增删改数据源与点位用的写上下文。

    Args: request, container, caller, idempotency_key, session。
    """
    return replace(
        _write_context(container, caller, idempotency_key, request),
        receipt_session=session,
    )


async def get_operate_context(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_OPERATE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteContext:
    """触碰现场设备的动作用的写上下文。

    Args: request, container, caller, idempotency_key。
    """
    return _write_context(container, caller, idempotency_key, request)


async def get_write_value_context(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(COLLECT_OPERATE))],
    idempotency_key: Annotated[str, Depends(require_idempotency_key)],
) -> WriteContext:
    """下发写值专用：幂等键**必填**。

    Args: request, container, caller, idempotency_key。
    """
    context = _write_context(container, caller, idempotency_key, request)
    return replace(
        context,
        idempotency=replace(
            context.idempotency, should_reserve_full_window=True
        ),
    )
