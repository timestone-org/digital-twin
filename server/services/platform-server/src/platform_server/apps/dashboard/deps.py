"""提供大屏组态面所需的校验依据与写请求上下文依赖。"""

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from platform_server.apps.collect.services.point_reference_lock import (
    lock_point_references,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_MANAGE,
)
from platform_server.apps.dashboard.services import ValidationContext
from platform_server.container import Container
from platform_server.deps import (
    WriteGate,
    get_caller,
    get_container,
    get_idempotency_key,
    get_session,
    require,
)

__all__ = [
    "WriteContext",
    "WriteGate",
    "get_caller",
    "get_container",
    "get_edit_context",
    "get_edit_gate",
    "get_idempotency_key",
    "get_manage_context",
    "get_manage_gate",
    "get_session",
    "get_validation_context",
    "require",
]


def get_validation_context(
    container: Annotated[Container, Depends(get_container)],
) -> ValidationContext:
    """提供大屏校验所需的外部目录与点位上下文。

    Args: container。
    """
    return ValidationContext(
        catalog=container.module_catalog,
        points=container.points,
        lock_point_references=lock_point_references,
    )


@dataclass(frozen=True)
class WriteContext(WriteGate):
    """封装写请求所需的幂等控制、调用者与校验上下文。"""

    validation: ValidationContext


def get_edit_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构建编辑大屏内容所需的幂等写门控。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


def get_manage_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DASHBOARD_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构建管理项目与大屏所需的幂等写门控。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


def get_edit_context(
    gate: Annotated[WriteGate, Depends(get_edit_gate)],
    validation: Annotated[ValidationContext, Depends(get_validation_context)],
) -> WriteContext:
    """构建编辑大屏内容所需的写请求上下文。

    Args: gate, validation。
    """
    return WriteContext(
        idempotency=gate.idempotency,
        idempotency_key=gate.idempotency_key,
        caller=gate.caller,
        receipt_session=gate.receipt_session,
        validation=validation,
    )


def get_manage_context(
    gate: Annotated[WriteGate, Depends(get_manage_gate)],
    validation: Annotated[ValidationContext, Depends(get_validation_context)],
) -> WriteContext:
    """构建管理项目与大屏所需的写请求上下文。

    Args: gate, validation。
    """
    return WriteContext(
        idempotency=gate.idempotency,
        idempotency_key=gate.idempotency_key,
        caller=gate.caller,
        receipt_session=gate.receipt_session,
        validation=validation,
    )
