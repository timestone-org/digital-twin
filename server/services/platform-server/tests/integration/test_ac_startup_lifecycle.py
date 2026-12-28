"""验证批次生命周期中的分片入队、跨月去重、重放幂等与蓄热时长落盘契约。"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Protocol

import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.legacy_hvac.shards import list_startup_shards_by_batch
from lib.stream import StreamEntry
from platform_server.apps.hvac.crud import (
    ac_startup_episode_crud,
    ac_startup_shard_crud,
)
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
    run_shard,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_service import (
    request_rebuild,
)
from platform_server.apps.hvac.startups import (
    OUTCOME_USABLE,
    SHARD_STATUS_DONE,
    SHARD_STATUS_PENDING,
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


async def test_a_rebuild_only_enqueues_and_never_extracts(
    db_session: AsyncSession,
) -> None:
    """验证重建计划仅创建待处理分片而不直接写入事件。

    Args: db_session。
    """
    room_id = await make_room(db_session, "入队")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    assert [message.month for message in plan.messages] == [
        "2026-01",
        "2026-02",
    ]
    assert plan.batch.shard_total == 2
    assert plan.batch.is_current is False
    assert (
        await ac_startup_episode_crud.list_by_batch(db_session, plan.batch.id)
        == []
    )
    shards = await list_startup_shards_by_batch(db_session, plan.batch.id)
    assert [shard.status for shard in shards] == [
        SHARD_STATUS_PENDING,
        SHARD_STATUS_PENDING,
    ]


async def test_an_episode_crossing_a_month_is_extracted_exactly_once(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证跨月开机事件在全部分片完成后恰好被抽取一次。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "跨月")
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
    found = await ac_startup_episode_crud.list_by_batch(
        db_session, plan.batch.id
    )
    assert len(found) == 1
    assert found[0].started_at == STARTED_AT
    assert found[0].complied_at == COMPLIED_AT
    assert found[0].duration_minutes == 30
    assert found[0].outcome == OUTCOME_USABLE


async def test_the_january_shard_reads_past_its_own_month(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证月度分片读取范围会按前后缓冲向邻月延伸。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "越界")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    await run_shard(worker_sessions, context, plan.messages[0])
    reader = context.reader
    assert isinstance(reader, StubReader)
    start, end = reader.windows[0]
    assert start == datetime(2025, 12, 31, 12, 0, tzinfo=UTC)
    assert end == datetime(2026, 2, 1, 1, 40, tzinfo=UTC)


async def test_the_batch_is_on_disk_before_the_plan_is_handed_back(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证重建请求在返回分片计划前已提交批次与分片记录。

    Args: db_session, monkeypatch。
    """
    room_id = await make_room(db_session, "先落盘")
    commits: list[str] = []
    committing = db_session.commit

    async def counted_commit() -> None:
        """记录提交次数并转发实际提交操作。"""
        commits.append("commit")
        await committing()

    monkeypatch.setattr(db_session, "commit", counted_commit)
    await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    assert commits == ["commit"]


async def test_the_february_shard_sees_the_start_but_does_not_write_it(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证后一月分片不会重复写入归属前一月的开机事件。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "归属")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    run = await run_shard(worker_sessions, context, plan.messages[1])
    assert run.episode_count == 0


async def test_replaying_a_message_writes_no_duplicate(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证重复消费同一分片消息不会产生重复事件或累加完成数。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "重放")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    context = context_for(crossing_rows())
    for _ in range(3):
        await run_shard(worker_sessions, context, plan.messages[0])
    found = await ac_startup_episode_crud.list_by_batch(
        db_session, plan.batch.id
    )
    assert len(found) == 1
    counts = await ac_startup_shard_crud.count_by_status(
        db_session, plan.batch.id
    )
    assert counts[SHARD_STATUS_DONE] == 1


async def test_a_shard_persists_the_idle_minutes_it_counted(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证分片写入开机事件时会持久化统计得到的全停时长。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "蓄热")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=WINDOW,
        rules=RULES,
        timezone="Asia/Shanghai",
    )
    for message in plan.messages:
        await run_shard(worker_sessions, context_for(crossing_rows()), message)
    episodes = await ac_startup_episode_crud.list_by_batch(
        db_session, plan.batch.id
    )
    assert [item.idle_minutes for item in episodes] == [40]
