"""验证不完整批次禁止晋升为当前批次及分片终态与事件计数契约。"""

import uuid
from datetime import UTC, datetime
from typing import cast

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.legacy_hvac.shards import (
    list_startup_shards_by_batch,
    mark_startup_shard,
)
from platform_server.apps.hvac.crud import (
    ac_startup_batch_crud,
    ac_startup_episode_crud,
)
from platform_server.apps.hvac.models import (
    AcStartupEpisode,
    AcStartupShard,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_extract import (
    SHARD_RUN_SKIPPED,
    ExtractionContext,
    run_shard,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_service import (
    fail_shard,
    finalize_if_complete,
    request_rebuild,
)
from platform_server.apps.hvac.startups import (
    OUTCOME_USABLE,
    SHARD_STATUS_DONE,
    SHARD_STATUS_PENDING,
)

RULES = ExtractionRules()  # 默认抽取规则
WINDOW = TimeWindow(  # 跨月测试抽取时间窗
    start=datetime(2026, 1, 1, tzinfo=UTC), end=datetime(2026, 3, 1, tzinfo=UTC)
)


async def make_room(session: AsyncSession, label: str) -> uuid.UUID:
    """建一个车间与一个房间，返回房间 id。

    Args: session, label。
    """
    workshop = Workshop(name=f"{label}车间{uuid.uuid4().hex[:8]}")
    session.add(workshop)
    await session.flush()
    room = Room(workshop_id=workshop.id, name=f"{label}房")
    session.add(room)
    await session.flush()
    return room.id


def bare_context() -> ExtractionContext:
    """构造无外部取数交互的最小抽取上下文。"""
    return ExtractionContext(
        reader=cast(AcSourceReader, object()), rules=RULES, max_rows=1
    )


async def test_a_shard_of_a_failed_batch_never_stays_pending(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证批次失败后在途分片会被收口为非待处理终态。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "半路判失败")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    await fail_shard(db_session, plan.messages[0], reason="外部数据源不可用")
    assert await finalize_if_complete(db_session, plan.batch.id) is not None

    stray = await run_shard(worker_sessions, bare_context(), plan.messages[1])
    assert stray.outcome == SHARD_RUN_SKIPPED
    statuses = {
        shard.status
        for shard in await list_startup_shards_by_batch(
            db_session, plan.batch.id
        )
    }
    assert SHARD_STATUS_PENDING not in statuses


async def test_an_extra_shard_row_cannot_stand_in_for_one_that_never_ran(
    db_session: AsyncSession,
) -> None:
    """验证计划外的已完成分片不能替代未执行的计划分片以完成收尾。

    Args: db_session。
    """
    room_id = await make_room(db_session, "凑数")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    await mark_startup_shard(
        db_session,
        AcStartupShard(batch_id=plan.batch.id, month="2026-01"),
        status=SHARD_STATUS_DONE,
    )
    await mark_startup_shard(
        db_session,
        AcStartupShard(batch_id=plan.batch.id, month="2025-12"),
        status=SHARD_STATUS_DONE,
    )

    assert await finalize_if_complete(db_session, plan.batch.id) is None
    assert await ac_startup_batch_crud.find_current(db_session, room_id) is None


async def test_the_database_refuses_to_make_an_incomplete_batch_current(
    db_session: AsyncSession,
) -> None:
    """验证数据约束拒绝将分片未完成的批次设为当前批次。

    Args: db_session。
    """
    room_id = await make_room(db_session, "缺片上台")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    with pytest.raises(IntegrityError):
        await db_session.execute(
            text(
                "UPDATE platform.hvac_ac_startup_batches "
                "SET status = 'ready', is_current = true WHERE id = :id"
            ),
            {"id": plan.batch.id},
        )
    await db_session.rollback()


async def test_the_database_refuses_a_current_batch_that_is_still_running(
    db_session: AsyncSession,
) -> None:
    """验证数据约束拒绝将仍在运行中的批次设为当前批次。

    Args: db_session。
    """
    room_id = await make_room(db_session, "跑着上台")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    with pytest.raises(IntegrityError):
        await db_session.execute(
            text(
                "UPDATE platform.hvac_ac_startup_batches "
                "SET is_current = true WHERE id = :id"
            ),
            {"id": plan.batch.id},
        )
    await db_session.rollback()


async def test_the_episode_count_grows_as_the_shards_finish(
    db_session: AsyncSession,
) -> None:
    """验证批次事件计数随分片完成进度实时累计。

    Args: db_session。
    """
    room_id = await make_room(db_session, "边跑边计数")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    await ac_startup_episode_crud.upsert_many(
        db_session,
        [
            AcStartupEpisode(
                batch_id=plan.batch.id,
                room_id=room_id,
                started_at=datetime(2026, 1, 5, 3, 0, tzinfo=UTC),
                running_set=["K11"],
                complied_at=datetime(2026, 1, 5, 3, 30, tzinfo=UTC),
                duration_minutes=30,
                outcome=OUTCOME_USABLE,
                readings={"K11": {"workshop_temp_avg": 28.0}},
            )
        ],
    )
    await mark_startup_shard(
        db_session,
        AcStartupShard(batch_id=plan.batch.id, month="2026-01"),
        status=SHARD_STATUS_DONE,
    )

    assert await finalize_if_complete(db_session, plan.batch.id) is None
    await db_session.flush()
    stored = await db_session.scalar(
        text(
            "SELECT episode_count FROM platform.hvac_ac_startup_batches "
            "WHERE id = :id"
        ),
        {"id": plan.batch.id},
    )
    assert stored == 1
