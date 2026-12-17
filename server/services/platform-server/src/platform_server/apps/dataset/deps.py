"""台账面自己的依赖注入件。

组合根、事务、闸 2 与幂等键是服务级公共件，在 `platform_server.deps` 里；
本模块只补几个带写权限判定的写上下文。
"""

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
from platform_server.apps.dataset.services.sessions import Sessions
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
    """增删改台账与列用的写上下文。

    ⚠ 直接用 `WriteGate` 而不另立子类：台账面不碰现场设备、也不广播采集计划，
    没有第三个协作者要带，空子类只是一层没有内容的间接。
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
    """建改删库公式用的写上下文。

    ⚠ 与台账的 `manage` 分成两个码：改一条库公式会同时改掉**所有**引用它的
    台账列，爆炸半径比改单张表的一列大一个量级（§9）。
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
    """取台账记录读模型所用的短事务工厂。Args: container。"""
    return container.database


def get_record_writer(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DATASET_RECORD_WRITE))],
    sessions: Annotated[Sessions, Depends(get_record_sessions)],
) -> RecordWriter:
    """录入 / 编辑 / 删除单行用的写上下文。

    Args: container, caller, sessions。
    """
    return _writer(container, caller, sessions)


def get_override_writer(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DATASET_OVERRIDE))],
    sessions: Annotated[Sessions, Depends(get_record_sessions)],
) -> RecordWriter:
    """人工修正用的写上下文。

    ⚠ 与录入分成两个码：修正值优先于点位聚合值，等同于篡改台账（§9）。
    Args: container, caller, sessions。
    """
    return _writer(container, caller, sessions)


def get_backfill_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(DATASET_BACKFILL))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteGate:
    """起 / 取消历史回填与起重算任务用的写上下文。

    ⚠ 带的是幂等键：回填与重算都是长任务，重试不该变成第二个任务（§6.3）。
    大批量改写历史行且吃满数据库，故自成一个码。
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
    """回填的起跑口。一个进程一份，随容器装配。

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
    """从路径与查询参数拼出一行的定位。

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
    """把组合根里的报脏口与时区、加上调用者，拧成一个写上下文。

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
    """重算任务的起跑口。一个进程一份，随容器装配。

    Args: container。
    """
    return container.dataset.recompute
