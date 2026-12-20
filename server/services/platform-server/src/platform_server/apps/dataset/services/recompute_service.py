"""提供台账重算任务的启动与进度查询服务。"""

import contextlib
import uuid

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.utils.ids import uuid7
from lib.utils.timeutils import to_utc, utcnow
from platform_server.apps.dataset.errors import (
    DatasetBackfillUnreadable,
    DatasetRecomputeBusy,
)
from platform_server.apps.dataset.schemas import RecomputeIn, RecomputeJobOut
from platform_server.apps.dataset.services.recompute_run import (
    STATUS_RUNNING,
    RecomputeJobState,
    RecomputeRunner,
)
from platform_server.apps.dataset.services.table_service import require_table

_logger = get_logger("platform.dataset.compute")


async def start_recompute(
    session: AsyncSession,
    runner: RecomputeRunner,
    *,
    table_id: uuid.UUID,
    payload: RecomputeIn,
) -> RecomputeJobOut:
    """创建并启动指定台账的重算任务，返回初始任务状态。

    Args: session, runner, table_id, payload。
    """
    table = await require_table(session, table_id)
    token = f"{runner.instance}:recompute:{uuid7().hex}"
    if not await runner.jobs.claim(table_id, token):
        raise DatasetRecomputeBusy(
            f"台账「{table.code}」正在回填或重算，等它结束再来"
        )
    now = utcnow()
    since = None if payload.since is None else to_utc(payload.since)
    until = None if payload.until is None else to_utc(payload.until)
    state = RecomputeJobState(
        table_id=str(table.id),
        table_code=table.code,
        status=STATUS_RUNNING,
        since=since,
        until=until,
        started_at=now,
        updated_at=now,
        message="重算中",
    )
    try:
        await runner.jobs.write(state, at=now)
    except Exception:
        with contextlib.suppress(Exception):
            await runner.jobs.release(table_id, token)
        raise
    runner.launch(state, token=token)
    _logger.info(
        "dataset_recompute_started", "重算任务已起", table_code=table.code
    )
    return _to_out(state.to_payload())


async def read_recompute(
    session: AsyncSession, runner: RecomputeRunner, *, table_id: uuid.UUID
) -> RecomputeJobOut | None:
    """查询指定台账当前的重算任务进度，无记录时返回空。

    Args: session, runner, table_id。
    """
    await require_table(session, table_id)
    found = await runner.jobs.read(table_id)
    return None if found is None else _to_out(found)


def _to_out(payload: dict[str, object]) -> RecomputeJobOut:
    """校验并将任务状态字典转换为出参模型。

    Args: payload。
    """
    try:
        return RecomputeJobOut.model_validate(payload)
    except ValidationError as error:
        raise DatasetBackfillUnreadable(
            "重算进度暂时读不出来，请稍后再看"
        ) from error
