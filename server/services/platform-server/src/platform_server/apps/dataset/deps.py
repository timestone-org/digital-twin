"""提供台账与公式域的依赖注入工厂。"""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.utils.timeutils import to_utc
from platform_server.apps.dataset.catalog import (
    DATASET_BACKFILL,
    DATASET_MANAGE,
    DATASET_OVERRIDE,
    DATASET_RECORD_WRITE,
    FORMULA_MANAGE,
)
from platform_server.apps.dataset.services import (
    Actor,
    BackfillRunner,
    RecomputeRunner,
    RecordLocator,
    RecordWriter,
)
from platform_server.apps.dataset.services.sessions import (
    PairedSessions,
    Sessions,
)
from platform_server.container import Container
from platform_server.deps import (
    WriteGate,
    get_container,
    get_idempotency_key,
    get_session,
    require,
)

__all__ = [
    "WriteGate",
    "get_backfill_gate",
    "get_backfill_runner",
    "get_container",
    "get_formula_context",
    "get_idempotency_key",
    "get_manage_context",
    "get_override_writer",
    "get_recompute_runner",
    "get_record_locator",
    "get_record_sessions",
    "get_record_writer",
    "get_session",
    "require",
]


def get_manage_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DATASET_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构造台账与列管理所需的写上下文。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


def get_formula_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(FORMULA_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构造公式库管理所需的写上下文。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


def get_record_sessions(
    container: Annotated[Container, Depends(get_container)],
) -> Sessions:
    """获取台账记录读写使用的会话工厂。Args: container。"""
    return PairedSessions(
        container.database, container.resolved_timeseries_database
    )


def get_record_writer(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DATASET_RECORD_WRITE))],
    sessions: Annotated[Sessions, Depends(get_record_sessions)],
) -> RecordWriter:
    """构造单行录入、修改与删除所需的写上下文。

    Args: container, caller, sessions。
    """
    return _writer(container, caller, sessions)


def get_override_writer(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DATASET_OVERRIDE))],
    sessions: Annotated[Sessions, Depends(get_record_sessions)],
) -> RecordWriter:
    """构造人工修正操作所需的写上下文。

    Args: container, caller, sessions。
    """
    return _writer(container, caller, sessions)


def get_backfill_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DATASET_BACKFILL))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteGate:
    """构造历史回填与全表重算任务所需的写上下文。

    Args: container, caller, idempotency_key。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
    )


def get_backfill_runner(
    container: Annotated[Container, Depends(get_container)],
) -> BackfillRunner:
    """获取进程级历史回填执行器。

    Args: container。
    """
    return container.dataset.backfill


def get_record_locator(
    table_id: uuid.UUID,
    row_id: uuid.UUID,
    ts: Annotated[datetime | None, Query()] = None,
    locator_ts: Annotated[
        datetime | None, Query(description="数据行精确时间，优先于 ts")
    ] = None,
) -> RecordLocator:
    """从路径与查询参数构造台账行定位信息。

    Args: table_id, row_id, ts, locator_ts。
    """
    stamp = locator_ts if locator_ts is not None else ts
    return RecordLocator(
        table_id=table_id,
        row_id=row_id,
        ts=None if stamp is None else to_utc(stamp),
        is_legacy=locator_ts is None,
    )


def _writer(
    container: Container, caller: CallerContext, sessions: Sessions
) -> RecordWriter:
    """组装具备权限标识的记录写入器。

    Args: container, caller, sessions。
    """
    return RecordWriter(
        sessions=sessions,
        dirty=container.dataset.dirty,
        timezone=container.dataset.timezone,
        actor=Actor(user_id=str(caller.user_id), name=caller.username),
        has_override_permission=DATASET_OVERRIDE in caller.permissions,
    )


def get_recompute_runner(
    container: Annotated[Container, Depends(get_container)],
) -> RecomputeRunner:
    """获取进程级重算任务执行器。

    Args: container。
    """
    return container.dataset.recompute
