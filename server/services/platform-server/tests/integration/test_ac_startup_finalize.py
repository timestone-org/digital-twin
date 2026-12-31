"""验证批次收尾时的原子切换、失败隔离、排除计数、批次清理与发布契约。"""

import logging
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Protocol, cast

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.legacy_hvac.shards import (
    list_startup_shards_by_batch,
    mark_startup_shard,
)
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.errors import TimeRangeInvalid
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
    AcStartupExclusion,
    AcStartupShard,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_bound_units,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.apps.hvac.services.ac_startup_extract import (
    SHARD_RUN_EXTRACTED,
    SHARD_RUN_ORPHANED,
    SHARD_RUN_SKIPPED,
    ExtractionContext,
    run_shard,
)
from platform_server.apps.hvac.services.ac_startup_queue import (
    ShardMessage,
    publish_shards,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_service import (
    fail_shard,
    finalize_if_complete,
    request_rebuild,
)
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_FAILED,
    BATCH_STATUS_READY,
    SHARD_STATUS_DONE,
    SHARD_STATUS_FAILED,
)


class RecordingStream(Protocol):
    """描述消息流记录替身的协议接口。"""

    entries: list[StreamEntry]


RULES = ExtractionRules()  # 默认抽取规则
SERIAL = "K11"  # 测试空调序列号前缀
SOURCE_OBJECT = "KTStartData_K11"  # 测试源表名
WINDOW = TimeWindow(  # 跨月测试抽取时间窗
    start=datetime(2026, 1, 1, tzinfo=UTC), end=datetime(2026, 3, 1, tzinfo=UTC)
)
STARTED_AT = datetime(2026, 1, 31, 23, 40, tzinfo=UTC)  # 跨月示例开机时刻
COMPLIED_AT = datetime(2026, 2, 1, 0, 10, tzinfo=UTC)  # 跨月示例达标时刻


class StubReader(AcSourceReader):
    """替掉取数的读取面，其余装配照旧。"""

    def __init__(self, rows: Sequence[SourceRow]) -> None:
        """初始化内存源数据读取替身。

        Args: rows。
        """
        self.rows = list(rows)
        self.windows: list[tuple[datetime, datetime]] = []
        self.asked: list[tuple[str, int, int]] = []

    @property
    def timezone(self) -> str:
        """返回数据源所属时区名称。"""
        return "Asia/Shanghai"

    async def fetch_samples(
        self,
        *,
        source_object: str,
        columns: Sequence[str],
        window: TimeWindow,
        row_limit: int,
    ) -> list[SourceRow]:
        """按时间窗筛选并返回预设源数据行。

        Args: source_object, columns, window, row_limit。
        """
        self.asked.append((source_object, len(columns), row_limit))
        self.windows.append((window.start, window.end))
        return [row for row in self.rows if window.start <= row.ts < window.end]


def row(ts: datetime, *, celsius: float, frequency: float) -> SourceRow:
    """一行源数据。

    Args: ts, celsius, frequency。
    """
    return SourceRow(
        ts=ts,
        values={
            "workshop_temp_avg": celsius,
            "workshop_humidity_avg": 55.0,
            "fan_frequency": frequency,
        },
    )


def crossing_rows() -> list[SourceRow]:
    """一段跨月的数据：全停 40 分钟 → 起机 → 跨过月界后达标。"""
    rows: list[SourceRow] = []
    cursor = STARTED_AT - timedelta(minutes=40)
    while cursor < STARTED_AT:
        rows.append(row(cursor, celsius=28.0, frequency=0.0))
        cursor += timedelta(minutes=1)
    while cursor < COMPLIED_AT:
        rows.append(row(cursor, celsius=27.0, frequency=40.0))
        cursor += timedelta(minutes=1)
    while cursor < COMPLIED_AT + timedelta(minutes=30):
        rows.append(row(cursor, celsius=24.0, frequency=40.0))
        cursor += timedelta(minutes=1)
    return rows


async def make_room(session: AsyncSession, label: str) -> uuid.UUID:
    """建一个车间、房间、空调、绑定与达标范围，返回房间 id。

    Args: session, label。
    """
    workshop = Workshop(name=f"{label}车间{uuid.uuid4().hex[:8]}")
    session.add(workshop)
    await session.flush()
    room = Room(workshop_id=workshop.id, name=f"{label}房")
    session.add(room)
    await session.flush()
    unit = AcUnit(
        room_id=room.id, serial=f"{SERIAL}-{label}", name=f"{label}机"
    )
    session.add(unit)
    await session.flush()
    session.add(
        AcDataBinding(
            ac_unit_id=unit.id,
            dataset="raw_minute",
            source_object=SOURCE_OBJECT,
        )
    )
    session.add(
        AcMetricLimit(
            ac_unit_id=unit.id,
            metric="workshop_temp_avg",
            lower_limit=None,
            upper_limit=26,
        )
    )
    await session.flush()
    return room.id


def context_for(rows: Sequence[SourceRow]) -> ExtractionContext:
    """一份跑分片用的上下文。

    Args: rows。
    """
    return ExtractionContext(
        reader=StubReader(rows), rules=RULES, max_rows=100000
    )


async def test_a_batch_becomes_current_only_after_every_shard_is_done(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证所有分片完成后批次才会晋升为当前批次。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "半份")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    await run_shard(worker_sessions, context, plan.messages[0])
    assert await finalize_if_complete(db_session, plan.batch.id) is None
    assert await ac_startup_batch_crud.find_current(db_session, room_id) is None
    await run_shard(worker_sessions, context, plan.messages[1])
    finished = await finalize_if_complete(db_session, plan.batch.id)
    assert finished is not None
    assert finished.status == BATCH_STATUS_READY
    assert finished.shard_done == 2
    assert finished.episode_count == 1
    current = await ac_startup_batch_crud.find_current(db_session, room_id)
    assert current is not None
    assert current.id == plan.batch.id


async def test_finalizing_twice_does_not_redo_the_swap(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证重复触发收尾操作仅首次生效。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "并发收尾")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    for message in plan.messages:
        await run_shard(worker_sessions, context, message)
    assert await finalize_if_complete(db_session, plan.batch.id) is not None
    assert await finalize_if_complete(db_session, plan.batch.id) is None


async def test_a_failed_shard_leaves_the_previous_batch_serving(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证新批次存在失败分片时保留原当前批次继续服务。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "失败")
    first = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    for message in first.messages:
        await run_shard(worker_sessions, context, message)
    await finalize_if_complete(db_session, first.batch.id)

    second = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    await run_shard(worker_sessions, context, second.messages[0])
    await mark_startup_shard(
        db_session,
        await _shard_of(db_session, second.batch.id, "2026-02"),
        status=SHARD_STATUS_FAILED,
        error="外部数据源不可用",
    )
    failed = await finalize_if_complete(db_session, second.batch.id)
    assert failed is not None
    assert failed.status == BATCH_STATUS_FAILED
    current = await ac_startup_batch_crud.find_current(db_session, room_id)
    assert current is not None
    assert current.id == first.batch.id


async def _shard_of(
    session: AsyncSession, batch_id: uuid.UUID, month: str
) -> AcStartupShard:
    """取一片，给失败标记用。

    Args: session, batch_id, month。
    """
    shards = await list_startup_shards_by_batch(session, batch_id)
    return next(shard for shard in shards if shard.month == month)


async def test_unmatched_exclusions_are_counted_on_the_batch(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证批次收尾时会统计未能匹配到事件的人工排除数量。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "排除计数")
    db_session.add(
        AcStartupExclusion(
            room_id=room_id,
            started_at=STARTED_AT,
            reason="对得上的那条",
            excluded_by="测试员",
        )
    )
    db_session.add(
        AcStartupExclusion(
            room_id=room_id,
            started_at=STARTED_AT + timedelta(minutes=7),
            reason="参数变过之后落空的那条",
            excluded_by="测试员",
        )
    )
    await db_session.flush()
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    for message in plan.messages:
        await run_shard(worker_sessions, context, message)
    finished = await finalize_if_complete(db_session, plan.batch.id)
    assert finished is not None
    assert finished.unmatched_exclusion_count == 1


async def test_finalizing_keeps_only_the_three_newest_batches(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证批次收尾后仅保留最近的三个批次。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "保留")
    context = context_for(crossing_rows())
    batch_ids: list[uuid.UUID] = []
    for index in range(4):
        plan = await request_rebuild(
            db_session,
            room_id=room_id,
            window=WINDOW,
            rules=RULES,
            timezone="Asia/Shanghai",
        )
        plan.batch.created_at = datetime(2026, 5, 1, tzinfo=UTC) + timedelta(
            days=index
        )
        batch_ids.append(plan.batch.id)
        for message in plan.messages:
            await run_shard(worker_sessions, context, message)
        await finalize_if_complete(db_session, plan.batch.id)
    kept = await ac_startup_batch_crud.list_by_room(
        db_session, room_id, limit=10
    )
    assert [item.id for item in kept] == batch_ids[:0:-1]


async def test_late_delivery_skips_work_but_preserves_the_completed_shard(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证终态批次收到重复投递时会跳过并保留已完成分片状态。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "迟到")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    for message in plan.messages:
        await run_shard(worker_sessions, context, message)
    await finalize_if_complete(db_session, plan.batch.id)

    late = await run_shard(worker_sessions, context, plan.messages[0])
    assert late.outcome == SHARD_RUN_SKIPPED
    assert late.episode_count == 0
    shard = await _shard_of(db_session, plan.batch.id, "2026-01")
    assert shard.status == SHARD_STATUS_DONE
    assert shard.error is None


async def test_a_message_for_a_vanished_batch_reports_itself_orphaned(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证批次已不存在时消费分片返回孤儿状态。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "无主")
    context = context_for(crossing_rows())
    ghost = ShardMessage(
        batch_id=uuid.uuid4(),
        room_id=room_id,
        month="2026-01",
        traceparent="00-" + "0" * 32 + "-" + "0" * 16 + "-01",
    )
    run = await run_shard(worker_sessions, context, ghost)
    assert run.outcome == SHARD_RUN_ORPHANED
    assert run.episode_count == 0


async def test_a_room_with_no_bound_units_yields_no_episodes(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证无绑定空调的房间执行分片后标记已抽取且事件数为零。

    Args: db_session, worker_sessions。
    """
    workshop = Workshop(name=f"空房车间{uuid.uuid4().hex[:8]}")
    db_session.add(workshop)
    await db_session.flush()
    room = Room(workshop_id=workshop.id, name="空房")
    db_session.add(room)
    await db_session.flush()
    plan = await request_rebuild(
        db_session,
        room_id=room.id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    run = await run_shard(worker_sessions, context, plan.messages[0])
    assert run.outcome == SHARD_RUN_EXTRACTED
    assert run.episode_count == 0


async def test_a_unit_without_limits_still_reports_its_frames(
    db_session: AsyncSession,
) -> None:
    """验证未配置达标范围的空调仍正常加载且达标范围为空字典。

    Args: db_session。
    """
    workshop = Workshop(name=f"无范围车间{uuid.uuid4().hex[:8]}")
    db_session.add(workshop)
    await db_session.flush()
    room = Room(workshop_id=workshop.id, name="无范围房")
    db_session.add(room)
    await db_session.flush()
    unit = AcUnit(room_id=room.id, serial="K99-无范围", name="无范围机")
    db_session.add(unit)
    await db_session.flush()
    db_session.add(
        AcDataBinding(
            ac_unit_id=unit.id,
            dataset="raw_minute",
            source_object=SOURCE_OBJECT,
        )
    )
    await db_session.flush()
    units = await load_bound_units(db_session, room.id)
    assert [bound.unit.bands for bound in units] == [{}]


async def test_a_failed_shard_records_its_reason(
    db_session: AsyncSession,
) -> None:
    """验证标记分片失败时持久化记录失败原因。

    Args: db_session。
    """
    room_id = await make_room(db_session, "失败原因")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    await fail_shard(db_session, plan.messages[0], reason="外部数据源不可用")
    shards = await list_startup_shards_by_batch(db_session, plan.batch.id)
    failed = next(item for item in shards if item.month == "2026-01")
    assert failed.status == SHARD_STATUS_FAILED
    assert failed.error == "外部数据源不可用"


async def test_a_very_long_failure_reason_is_trimmed(
    db_session: AsyncSession,
) -> None:
    """验证超长分片失败原因会被截断至最大长度限制。

    Args: db_session。
    """
    room_id = await make_room(db_session, "超长原因")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    await fail_shard(db_session, plan.messages[0], reason="错" * 900)
    shards = await list_startup_shards_by_batch(db_session, plan.batch.id)
    failed = next(item for item in shards if item.month == "2026-01")
    assert failed.error is not None
    assert len(failed.error) == 500


async def test_a_configuration_change_is_not_logged_as_a_shard_failure(
    db_session: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    worker_sessions: MakerSessions,
) -> None:
    """验证因配置变更导致批次失败时记录配置变更事件而非分片失败日志。

    Args: db_session, caplog, worker_sessions。
    """
    room_id = await make_room(db_session, "改配置")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    for message in plan.messages:
        await run_shard(worker_sessions, context, message)
    await db_session.execute(
        update(AcMetricLimit)
        .where(AcMetricLimit.metric == "workshop_temp_avg")
        .values(upper_limit=27)
    )
    with caplog.at_level(logging.INFO):
        failed = await finalize_if_complete(db_session, plan.batch.id)
    assert failed is not None
    assert failed.status == BATCH_STATUS_FAILED
    events = [record.getMessage() for record in caplog.records]
    assert "ac_startup_batch_config_changed" in events
    assert "ac_startup_batch_failed" not in events


async def test_a_fetch_that_hits_the_row_limit_fails_the_shard(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证取数触及行数上限时分片执行抛出异常。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "截断")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = ExtractionContext(
        reader=StubReader(crossing_rows()), rules=RULES, max_rows=5
    )
    with pytest.raises(ValueError, match="上限"):
        await run_shard(worker_sessions, context, plan.messages[0])


async def test_an_empty_failure_reason_still_records_the_failure(
    db_session: AsyncSession,
) -> None:
    """验证传入空失败原因时仍将分片置为失败并写入默认原因。

    Args: db_session。
    """
    room_id = await make_room(db_session, "空原因")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    await fail_shard(db_session, plan.messages[0], reason="")
    shards = await list_startup_shards_by_batch(db_session, plan.batch.id)
    failed = next(item for item in shards if item.month == "2026-01")
    assert failed.status == SHARD_STATUS_FAILED
    assert failed.error


async def test_an_empty_window_is_rejected_before_a_batch_exists(
    db_session: AsyncSession,
) -> None:
    """验证空时间窗重建请求在创建批次前被拒绝。

    Args: db_session。
    """
    room_id = await make_room(db_session, "空区间")
    empty = TimeWindow(start=WINDOW.start, end=WINDOW.start)
    with pytest.raises(TimeRangeInvalid):
        await request_rebuild(
            db_session,
            room_id=room_id,
            window=empty,
            rules=RULES,
            timezone="Asia/Shanghai",
        )


async def test_publishing_a_plan_puts_every_shard_on_the_stream(
    db_session: AsyncSession, stream: object
) -> None:
    """验证发布重建计划时将全部待跑分片及追踪上下文投递到消息流。

    Args: db_session, stream。
    """
    room_id = await make_room(db_session, "投递")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    published = await publish_shards(
        cast(StreamLike, stream),
        target=StreamGroup(stream="s", group="g", consumer="c"),
        messages=list(plan.messages),
    )
    assert len(published) == 2
    entries = cast(RecordingStream, stream).entries
    assert [item.fields["month"] for item in entries] == [
        "2026-01",
        "2026-02",
    ]
    assert all("traceparent" in item.fields for item in entries)
