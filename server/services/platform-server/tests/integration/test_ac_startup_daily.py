"""验证每日增量抽取的幂等追加、窗口替换、跨日重判与跳过契约。"""

import uuid
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from platform_server.apps.hvac.crud import (
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_exclusion_crud,
)
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
    AcStartupBatch,
    AcStartupExclusion,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services import (
    ac_startup_daily,
    ac_startup_rules,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.apps.hvac.services.ac_startup_daily import (
    DAILY_RUN_APPENDED,
    DAILY_RUN_SKIPPED,
    append_day,
    day_bounds,
)
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    ExtractionRules,
)
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
)

pytestmark = pytest.mark.requires_postgres

RULES = ExtractionRules()  # 默认抽取规则
SHANGHAI = "Asia/Shanghai"  # 测试业务时区
SOURCE_OBJECT = "KTStartData_K11"  # 测试源表名
DAY = date(2026, 8, 12)  # 测试目标日期
STARTED_AT = datetime(2026, 8, 12, 1, 0, tzinfo=UTC)  # 示例开机时刻
COMPLIED_AT = STARTED_AT + timedelta(minutes=20)  # 示例达标时刻


class StubReader(AcSourceReader):
    """替掉取数的读取面，其余装配照旧。"""

    def __init__(self, rows: Sequence[SourceRow]) -> None:
        """初始化内存源数据读取替身。

        Args: rows。
        """
        self.rows = list(rows)
        self.windows: list[tuple[datetime, datetime]] = []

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
        del source_object, columns, row_limit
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


def one_startup(started_at: datetime, complied_at: datetime) -> list[SourceRow]:
    """全停 40 分钟 → 起机 → 达标 → 再跑 30 分钟。

    Args: started_at, complied_at。
    """
    rows: list[SourceRow] = []
    cursor = started_at - timedelta(minutes=40)
    while cursor < started_at:
        rows.append(row(cursor, celsius=28.0, frequency=0.0))
        cursor += timedelta(minutes=1)
    while cursor < complied_at:
        rows.append(row(cursor, celsius=27.0, frequency=40.0))
        cursor += timedelta(minutes=1)
    while cursor < complied_at + timedelta(minutes=30):
        rows.append(row(cursor, celsius=24.0, frequency=40.0))
        cursor += timedelta(minutes=1)
    return rows


def context_for(rows: Sequence[SourceRow]) -> ExtractionContext:
    """一份跑抽取用的上下文。

    Args: rows。
    """
    return ExtractionContext(
        reader=StubReader(rows), rules=RULES, max_rows=100000
    )


async def make_room(session: AsyncSession, label: str) -> uuid.UUID:
    """建车间、房间、空调、数据源绑定与达标范围，返回房间 id。

    Args: session, label。
    """
    workshop = Workshop(name=f"{label}车间{uuid.uuid4().hex[:8]}")
    session.add(workshop)
    await session.flush()
    room = Room(workshop_id=workshop.id, name=f"{label}房")
    session.add(room)
    await session.flush()
    unit = AcUnit(
        room_id=room.id, serial=f"K11-{uuid.uuid4().hex[:6]}", name="机组"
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


async def seed_batch(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    fingerprint: str | None = None,
    logic_version: int | None = None,
) -> AcStartupBatch:
    """给房间种一个当前批次，窗口停在这一天开始之前。

    Args: session, room_id, fingerprint, logic_version。
    """
    bounds = day_bounds(DAY, SHANGHAI)
    configuration = await load_configuration(
        session, room_id, timezone=SHANGHAI, rules=RULES
    )
    batch = AcStartupBatch(
        room_id=room_id,
        params_fingerprint=fingerprint or configuration.fingerprint(),
        configuration_snapshot=configuration.snapshot(),
        logic_version=(
            LOGIC_VERSION if logic_version is None else logic_version
        ),
        window_start=bounds.start - timedelta(days=30),
        window_end=bounds.start,
        status=BATCH_STATUS_READY,
        is_current=True,
        shard_total=1,
        shard_done=1,
        episode_count=0,
    )
    session.add(batch)
    await session.flush()
    return batch


async def test_a_day_lands_in_the_current_batch(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证当日增量抽取将事件写入当前批次并推进窗口与计数。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "日增")
    batch = await seed_batch(db_session, room_id)
    run = await append_day(
        worker_sessions,
        context_for(one_startup(STARTED_AT, COMPLIED_AT)),
        room_id=room_id,
        day=DAY,
        timezone=SHANGHAI,
    )
    assert run.outcome == DAILY_RUN_APPENDED
    assert run.appended == 1
    episodes = await ac_startup_episode_crud.list_by_batch(db_session, batch.id)
    assert [item.started_at for item in episodes] == [STARTED_AT]
    assert episodes[0].outcome == OUTCOME_USABLE
    assert episodes[0].duration_minutes == 20
    await db_session.refresh(batch)
    assert batch.window_end == day_bounds(DAY, SHANGHAI).end
    assert batch.episode_count == 1


async def test_rerunning_the_same_day_changes_nothing(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证重复执行同一天的增量抽取结果保持幂等。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "重跑")
    batch = await seed_batch(db_session, room_id)
    context = context_for(one_startup(STARTED_AT, COMPLIED_AT))
    for _ in range(3):
        await append_day(
            worker_sessions,
            context,
            room_id=room_id,
            day=DAY,
            timezone=SHANGHAI,
        )
    episodes = await ac_startup_episode_crud.list_by_batch(db_session, batch.id)
    assert len(episodes) == 1
    await db_session.refresh(batch)
    assert batch.episode_count == 1


async def test_a_shifted_start_replaces_the_old_row_instead_of_doubling(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证重判后起始时刻平移时会替换旧事件而非产生重复行。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "平移")
    batch = await seed_batch(db_session, room_id)
    await append_day(
        worker_sessions,
        context_for(one_startup(STARTED_AT, COMPLIED_AT)),
        room_id=room_id,
        day=DAY,
        timezone=SHANGHAI,
    )
    moved = STARTED_AT + timedelta(minutes=7)
    await append_day(
        worker_sessions,
        context_for(one_startup(moved, moved + timedelta(minutes=20))),
        room_id=room_id,
        day=DAY,
        timezone=SHANGHAI,
    )
    episodes = await ac_startup_episode_crud.list_by_batch(db_session, batch.id)
    assert [item.started_at for item in episodes] == [moved]


async def test_last_nights_tail_is_rejudged_by_tonights_run(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证前一日深夜未完成开机在次日增量抽取时会被重新判定。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "尾巴")
    batch = await seed_batch(db_session, room_id)
    tail_start = day_bounds(DAY, SHANGHAI).end - timedelta(minutes=30)
    rows = one_startup(tail_start, tail_start + timedelta(minutes=40))
    run = await append_day(
        worker_sessions,
        context_for(rows),
        room_id=room_id,
        day=DAY + timedelta(days=1),
        timezone=SHANGHAI,
    )
    assert run.outcome == DAILY_RUN_APPENDED
    episodes = await ac_startup_episode_crud.list_by_batch(db_session, batch.id)
    assert [item.started_at for item in episodes] == [tail_start]
    assert episodes[0].outcome == OUTCOME_USABLE


async def test_a_room_without_a_current_batch_is_skipped_with_a_reason(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证无当前批次的房间执行增量抽取时跳过并返回原因。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "无批次")
    run = await append_day(
        worker_sessions,
        context_for([]),
        room_id=room_id,
        day=DAY,
        timezone=SHANGHAI,
    )
    assert run.outcome == DAILY_RUN_SKIPPED
    assert "全量抽取" in (run.reason or "")


async def test_a_fingerprint_mismatch_skips_instead_of_mixing_two_rulesets(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证参数指纹不一致时跳过增量抽取而不混写结果。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "指纹")
    batch = await seed_batch(db_session, room_id, fingerprint="f" * 64)
    run = await append_day(
        worker_sessions,
        context_for(one_startup(STARTED_AT, COMPLIED_AT)),
        room_id=room_id,
        day=DAY,
        timezone=SHANGHAI,
    )
    assert run.outcome == DAILY_RUN_SKIPPED
    assert "全量重算" in (run.reason or "")
    episodes = await ac_startup_episode_crud.list_by_batch(db_session, batch.id)
    assert episodes == []


@pytest.mark.parametrize(
    "logic_version", [2, 3, 4, 6], ids=["v2", "v3", "v4", "future"]
)
async def test_an_incompatible_logic_version_skips(
    db_session: AsyncSession, worker_sessions: MakerSessions, logic_version: int
) -> None:
    """验证不兼容的抽取逻辑版本会跳过增量抽取。

    Args: db_session, worker_sessions, logic_version。
    """
    room_id = await make_room(db_session, "版本")
    await seed_batch(db_session, room_id, logic_version=logic_version)
    run = await append_day(
        worker_sessions,
        context_for(one_startup(STARTED_AT, COMPLIED_AT)),
        room_id=room_id,
        day=DAY,
        timezone=SHANGHAI,
    )
    assert run.outcome == DAILY_RUN_SKIPPED
    assert "抽取逻辑" in (run.reason or "")


async def test_default_daily_extraction_can_continue_a_compatible_v3_batch(
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证默认增量抽取可继续向兼容的历史版本批次追加数据。

    Args: db_session, worker_sessions, monkeypatch。
    """
    monkeypatch.setattr(ac_startup_rules, "LOGIC_VERSION", 4)
    monkeypatch.setattr(ac_startup_daily, "LOGIC_VERSION", 4)
    room_id = await make_room(db_session, "兼容版本")
    await seed_batch(db_session, room_id, logic_version=3)
    run = await append_day(
        worker_sessions,
        context_for(one_startup(STARTED_AT, COMPLIED_AT)),
        room_id=room_id,
        day=DAY,
        timezone=SHANGHAI,
    )
    assert run.outcome == DAILY_RUN_APPENDED


async def test_a_manual_exclusion_survives_the_window_replace(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证窗口替换后既有人工排除记录仍完整保留。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "排除")
    await seed_batch(db_session, room_id)
    db_session.add(
        AcStartupExclusion(
            room_id=room_id,
            started_at=STARTED_AT,
            reason="这次是调试",
            excluded_by="tester",
        )
    )
    await db_session.flush()
    await append_day(
        worker_sessions,
        context_for(one_startup(STARTED_AT, COMPLIED_AT)),
        room_id=room_id,
        day=DAY,
        timezone=SHANGHAI,
    )
    found = await ac_startup_batch_crud.find_current(db_session, room_id)
    assert found is not None
    assert (
        len(await ac_startup_episode_crud.list_by_batch(db_session, found.id))
        == 1
    )
    kept = await ac_startup_exclusion_crud.find(
        db_session, room_id=room_id, started_at=STARTED_AT
    )
    assert kept is not None
    assert kept.reason == "这次是调试"


async def test_the_window_end_only_moves_forward(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证回补历史日期不会回退当前批次的窗口结束时刻。

    Args: db_session, worker_sessions。
    """
    room_id = await make_room(db_session, "回补")
    batch = await seed_batch(db_session, room_id)
    context = context_for(one_startup(STARTED_AT, COMPLIED_AT))
    await append_day(
        worker_sessions, context, room_id=room_id, day=DAY, timezone=SHANGHAI
    )
    await db_session.refresh(batch)
    reached = batch.window_end
    await append_day(
        worker_sessions,
        context,
        room_id=room_id,
        day=DAY - timedelta(days=5),
        timezone=SHANGHAI,
    )
    await db_session.refresh(batch)
    assert batch.window_end == reached
