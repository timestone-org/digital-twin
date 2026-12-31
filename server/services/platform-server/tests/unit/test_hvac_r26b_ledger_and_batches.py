"""验证 HVAC 台账写路径、批次分片批量统计与重算锁房契约。"""

import uuid
from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    RoomLocation,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    ac_shutdown_shard_crud,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_shard_crud,
    ac_unit_crud,
    room_crud,
    workshop_crud,
)
from platform_server.apps.hvac.errors import RoomNotFound, WorkshopNotFound
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcStartupBatch,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.schemas import (
    AcUnitCreateIn,
    AcUnitUpdateIn,
    RoomUpdateIn,
    TimeWindow,
    WorkshopCreateIn,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_query,
    ac_shutdown_service,
    ac_startup_query,
    ac_startup_service,
    ac_unit_service,
    room_service,
    workshop_service,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownExtractionRules,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_FAILED,
    BATCH_STATUS_READY,
    BATCH_STATUS_RUNNING,
    SHARD_STATUS_DONE,
    SHARD_STATUS_FAILED,
    SHARD_STATUS_PENDING,
)

BASE = datetime(2026, 2, 1, 8, 0, tzinfo=UTC)  # 测试基准时刻
TZ = "Asia/Shanghai"  # 测试业务时区
WORKSHOP_A = uuid.UUID("01960000-0000-7000-8000-000000001001")  # 测试车间 A
WORKSHOP_B = uuid.UUID("01960000-0000-7000-8000-000000001002")  # 测试车间 B
ROOM_A = uuid.UUID("01960000-0000-7000-8000-000000001011")  # 测试房间 A
ROOM_B = uuid.UUID("01960000-0000-7000-8000-000000001012")  # 测试房间 B
UNIT_ID = uuid.UUID("01960000-0000-7000-8000-000000001021")  # 测试空调标识
BATCH_A = uuid.UUID("01960000-0000-7000-8000-000000001031")  # 测试批次 A
BATCH_B = uuid.UUID("01960000-0000-7000-8000-000000001032")  # 测试批次 B
BATCH_C = uuid.UUID("01960000-0000-7000-8000-000000001033")  # 测试批次 C


class _SingleSession:
    """将单个异步会话包装为 Sessions 协议提供给读侧测试。"""

    def __init__(self, session: AsyncSession) -> None:
        """初始化测试会话容器。Args: session。"""
        self._session = session

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """以异步上下文管理器形式返回固定会话。"""
        yield self._session


def _unit() -> AcUnit:
    """构造测试用空调实体。"""
    return AcUnit(
        id=UNIT_ID,
        room_id=ROOM_A,
        serial="K01",
        name="一号机",
        created_at=BASE,
        updated_at=BASE,
    )


def _room() -> Room:
    """构造测试用房间实体。"""
    return Room(
        id=ROOM_A,
        workshop_id=WORKSHOP_A,
        name="洁净室",
        created_at=BASE,
        updated_at=BASE,
    )


def _location(room_id: uuid.UUID, workshop_id: uuid.UUID) -> RoomLocation:
    """构造测试用房间位置值对象。Args: room_id, workshop_id。"""
    suffix = "A" if room_id == ROOM_A else "B"
    return RoomLocation(
        room_id=room_id,
        room_name=f"房间{suffix}",
        workshop_id=workshop_id,
        workshop_name=f"车间{suffix}",
    )


def _configuration() -> RoomConfiguration:
    """构造含单台已绑定机组的房间配置快照。"""
    rules = ExtractionRules()
    return RoomConfiguration(
        units=(
            BoundUnit(
                unit=RoomUnit(serial="K01", bands={}),
                source_object="KTStartData_K01",
            ),
        ),
        members=("K01",),
        timezone=TZ,
        rules_fingerprint=rules.fingerprint(),
        rules=rules,
    )


def _batch_fields(
    batch_id: uuid.UUID,
    *,
    status: str,
    is_current: bool,
    params_fingerprint: str,
) -> dict[str, object]:
    """构造开/关机批次实体共用的列字典。

    Args: batch_id, status, is_current, params_fingerprint。
    """
    return {
        "id": batch_id,
        "room_id": ROOM_A,
        "params_fingerprint": params_fingerprint,
        "logic_version": 1,
        "window_start": BASE,
        "window_end": BASE + timedelta(days=30),
        "status": status,
        "is_current": is_current,
        "shard_total": 3,
        "shard_done": 0,
        "episode_count": 5,
        "unmatched_exclusion_count": 1,
        "created_at": BASE,
        "updated_at": BASE,
    }


def _startup_batch(
    batch_id: uuid.UUID,
    *,
    status: str = BATCH_STATUS_READY,
    is_current: bool = False,
    params_fingerprint: str = "fp-startup",
) -> AcStartupBatch:
    """构造测试用开机批次实体。

    Args: batch_id, status, is_current, params_fingerprint。
    """
    return AcStartupBatch(
        **_batch_fields(
            batch_id,
            status=status,
            is_current=is_current,
            params_fingerprint=params_fingerprint,
        )
    )


def _shutdown_batch(
    batch_id: uuid.UUID,
    *,
    status: str = BATCH_STATUS_READY,
    is_current: bool = False,
    params_fingerprint: str = "fp-shutdown",
) -> AcShutdownBatch:
    """构造测试用关机批次实体。

    Args: batch_id, status, is_current, params_fingerprint。
    """
    return AcShutdownBatch(
        **_batch_fields(
            batch_id,
            status=status,
            is_current=is_current,
            params_fingerprint=params_fingerprint,
        )
    )


def _patch_batch_queries(
    monkeypatch: pytest.MonkeyPatch,
    *,
    batch_crud: object,
    shard_crud: object,
    rows: Sequence[object],
    current: object | None,
    counts: dict[uuid.UUID, dict[str, int]],
) -> AsyncMock:
    """按单次测试场景注入批次列表、当前批次与批量分片计数桩。

    Args: monkeypatch, batch_crud, shard_crud, rows, current, counts。
    """
    count_many = AsyncMock(return_value=counts)
    monkeypatch.setattr(
        batch_crud, "list_by_room", AsyncMock(return_value=list(rows))
    )
    monkeypatch.setattr(
        batch_crud, "find_current", AsyncMock(return_value=current)
    )
    monkeypatch.setattr(shard_crud, "count_by_status_many", count_many)
    return count_many


async def test_update_ac_unit_reuses_target_location_when_room_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更新空调房间时仅查询一次位置并复用结果。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    locations = AsyncMock(return_value={ROOM_B: _location(ROOM_B, WORKSHOP_B)})
    monkeypatch.setattr(
        ac_unit_service, "lock_units", AsyncMock(return_value=[_unit()])
    )
    monkeypatch.setattr(room_crud, "locations", locations)
    monkeypatch.setattr(
        ac_unit_service.ac_model_crud,
        "list_by_rooms",
        AsyncMock(return_value=[]),
    )
    monkeypatch.setattr(
        ac_unit_service,
        "_present",
        AsyncMock(side_effect=AssertionError("unexpected _present")),
    )

    out = await ac_unit_service.update_ac_unit(
        session,
        ac_unit_id=UNIT_ID,
        payload=AcUnitUpdateIn(room_id=ROOM_B, name="新名称"),
    )

    assert (out.id, out.name) == (UNIT_ID, "新名称")
    assert (out.room.id, out.room.name) == (ROOM_B, "房间B")
    assert (out.workshop.id, out.workshop.name) == (WORKSHOP_B, "车间B")
    locations.assert_awaited_once_with(session, frozenset({ROOM_B}))
    session.flush.assert_awaited_once()


async def test_update_ac_unit_falls_back_to_present_when_room_unchanged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未改派房间时更新空调走展示查询且仅查一次位置。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    locations = AsyncMock(return_value={ROOM_A: _location(ROOM_A, WORKSHOP_A)})
    monkeypatch.setattr(
        ac_unit_service, "lock_units", AsyncMock(return_value=[_unit()])
    )
    monkeypatch.setattr(room_crud, "locations", locations)

    out = await ac_unit_service.update_ac_unit(
        session,
        ac_unit_id=UNIT_ID,
        payload=AcUnitUpdateIn(name="改名不搬家"),
    )

    assert (out.name, out.room.id, out.workshop.id) == (
        "改名不搬家",
        ROOM_A,
        WORKSHOP_A,
    )
    locations.assert_awaited_once_with(session, frozenset({ROOM_A}))
    session.flush.assert_awaited_once()


async def test_update_ac_unit_raises_when_target_room_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证目标房间缺失时在 flush 前抛 RoomNotFound。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        ac_unit_service, "lock_units", AsyncMock(return_value=[_unit()])
    )
    monkeypatch.setattr(room_crud, "locations", AsyncMock(return_value={}))

    with pytest.raises(RoomNotFound):
        await ac_unit_service.update_ac_unit(
            session, ac_unit_id=UNIT_ID, payload=AcUnitUpdateIn(room_id=ROOM_B)
        )
    session.flush.assert_not_awaited()


async def test_create_ac_unit_keeps_separate_room_lock_and_location_query(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证新建空调保持单表加锁与关联位置查询分离。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)

    def capture_add(entity: object) -> None:
        """模拟新建空调 flush 后的主键与时间戳赋值。Args: entity。"""
        assert isinstance(entity, AcUnit)
        entity.id = UNIT_ID
        entity.created_at = BASE
        entity.updated_at = BASE

    session.add = MagicMock(side_effect=capture_add)
    lock_config = AsyncMock()
    locations = AsyncMock(return_value={ROOM_A: _location(ROOM_A, WORKSHOP_A)})
    monkeypatch.setattr(room_crud, "lock_configuration", lock_config)
    monkeypatch.setattr(room_crud, "locations", locations)

    out = await ac_unit_service.create_ac_unit(
        session,
        payload=AcUnitCreateIn(serial="K01", name="一号机", room_id=ROOM_A),
    )

    assert (out.id, out.room.id) == (UNIT_ID, ROOM_A)
    lock_config.assert_awaited_once_with(session, frozenset({ROOM_A}))
    locations.assert_awaited_once_with(session, frozenset({ROOM_A}))


async def test_create_workshop_skips_child_count_queries_and_returns_zeros(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证新建车间不查下属计数并直接返回零计数。Args: monkeypatch。"""
    assert Workshop.__mapper__.eager_defaults is True
    session = AsyncMock(spec=AsyncSession)

    def populate_defaults(entity: object) -> None:
        """模拟 flush 返回主键与时间戳默认列。Args: entity。"""
        assert isinstance(entity, Workshop)
        entity.id = WORKSHOP_A
        entity.created_at = BASE
        entity.updated_at = BASE

    session.add = MagicMock(side_effect=populate_defaults)
    monkeypatch.setattr(
        workshop_crud,
        "room_counts",
        AsyncMock(side_effect=AssertionError("unexpected room_counts")),
    )
    monkeypatch.setattr(
        workshop_crud,
        "ac_unit_counts",
        AsyncMock(side_effect=AssertionError("unexpected ac_unit_counts")),
    )

    out = await workshop_service.create_workshop(
        session, payload=WorkshopCreateIn(name="东区车间")
    )

    assert (out.id, out.name, out.room_count, out.ac_unit_count) == (
        WORKSHOP_A,
        "东区车间",
        0,
        0,
    )
    assert (out.created_at, out.updated_at) == (BASE, BASE)
    session.flush.assert_awaited_once()


async def test_update_room_reuses_target_workshop_without_duplicate_lookup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证修改房间车间时仅查询一次目标车间并复用。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    target = Workshop(
        id=WORKSHOP_B, name="西区车间", created_at=BASE, updated_at=BASE
    )
    require_workshop = AsyncMock(return_value=target)
    count_by_room = AsyncMock(return_value=3)
    monkeypatch.setattr(room_crud, "get", AsyncMock(return_value=_room()))
    monkeypatch.setattr(room_service, "require_workshop", require_workshop)
    monkeypatch.setattr(ac_unit_crud, "count_by_room", count_by_room)

    out = await room_service.update_room(
        session,
        room_id=ROOM_A,
        payload=RoomUpdateIn(workshop_id=WORKSHOP_B, name="新洁净室"),
    )

    assert (out.id, out.name, out.ac_unit_count) == (ROOM_A, "新洁净室", 3)
    assert (out.workshop.id, out.workshop.name) == (WORKSHOP_B, "西区车间")
    require_workshop.assert_awaited_once_with(session, WORKSHOP_B)
    count_by_room.assert_awaited_once_with(session, ROOM_A)
    session.flush.assert_awaited_once()


async def test_update_room_looks_up_owner_workshop_once_when_unchanged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未变更车间时更新房间仅在展示阶段查一次车间。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    owner = Workshop(
        id=WORKSHOP_A, name="东区车间", created_at=BASE, updated_at=BASE
    )
    require_workshop = AsyncMock(return_value=owner)
    monkeypatch.setattr(room_crud, "get", AsyncMock(return_value=_room()))
    monkeypatch.setattr(room_service, "require_workshop", require_workshop)
    monkeypatch.setattr(
        ac_unit_crud, "count_by_room", AsyncMock(return_value=2)
    )

    out = await room_service.update_room(
        session, room_id=ROOM_A, payload=RoomUpdateIn(name="洁净室二期")
    )

    assert (out.name, out.workshop.id, out.ac_unit_count) == (
        "洁净室二期",
        WORKSHOP_A,
        2,
    )
    require_workshop.assert_awaited_once_with(session, WORKSHOP_A)


async def test_update_room_raises_when_target_workshop_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证目标车间缺失时在 flush 前抛 WorkshopNotFound。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(room_crud, "get", AsyncMock(return_value=_room()))
    monkeypatch.setattr(
        room_service,
        "require_workshop",
        AsyncMock(side_effect=WorkshopNotFound("车间不存在")),
    )

    with pytest.raises(WorkshopNotFound):
        await room_service.update_room(
            session,
            room_id=ROOM_A,
            payload=RoomUpdateIn(workshop_id=WORKSHOP_B),
        )
    session.flush.assert_not_awaited()


async def test_shard_count_by_status_many_empty_and_grouped() -> None:
    """验证开/关机分片批量统计空输入零查询且多批次单条聚合分组正确。"""
    for crud, table_name in (
        (ac_startup_shard_crud, "hvac_ac_startup_shards"),
        (ac_shutdown_shard_crud, "hvac_ac_shutdown_shards"),
    ):
        empty_session = AsyncMock(spec=AsyncSession)
        assert await crud.count_by_status_many(empty_session, []) == {}
        empty_session.execute.assert_not_awaited()

        session = AsyncMock(spec=AsyncSession)
        result = MagicMock()
        result.all.return_value = [
            (BATCH_A, SHARD_STATUS_DONE, 2),
            (BATCH_A, SHARD_STATUS_FAILED, 1),
            (BATCH_B, SHARD_STATUS_PENDING, 4),
        ]
        session.execute.return_value = result

        grouped = await crud.count_by_status_many(
            session, [BATCH_A, BATCH_B, BATCH_A, BATCH_C]
        )

        assert grouped == {
            BATCH_A: {SHARD_STATUS_DONE: 2, SHARD_STATUS_FAILED: 1},
            BATCH_B: {SHARD_STATUS_PENDING: 4},
            BATCH_C: {},
        }
        session.execute.assert_awaited_once()
        compiled = str(
            session.execute.await_args.args[0].compile(
                dialect=postgresql.dialect()
            )
        )
        assert table_name in compiled
        assert "GROUP BY" in compiled
        assert " IN " in compiled


async def test_list_startup_batches_batches_shard_counts_and_reuses_current(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开机批次列表批量查分片并复用或构造当前批次。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    sessions = _SingleSession(session)
    reader = MagicMock(spec=AcSourceReader)
    reader.timezone = TZ
    config = _configuration()
    expected_fp = config.fingerprint()

    monkeypatch.setattr(room_crud, "get", AsyncMock(return_value=_room()))
    monkeypatch.setattr(
        ac_startup_query, "load_configuration", AsyncMock(return_value=config)
    )
    monkeypatch.setattr(
        ac_startup_episode_crud,
        "coverage",
        AsyncMock(return_value=[(["K01"], 5)]),
    )
    monkeypatch.setattr(
        ac_startup_shard_crud,
        "count_by_status",
        AsyncMock(side_effect=AssertionError("unexpected single count")),
    )

    batch_current = _startup_batch(
        BATCH_A, is_current=True, params_fingerprint=expected_fp
    )
    batch_other = _startup_batch(
        BATCH_B, status=BATCH_STATUS_FAILED, is_current=False
    )
    count_in = _patch_batch_queries(
        monkeypatch,
        batch_crud=ac_startup_batch_crud,
        shard_crud=ac_startup_shard_crud,
        rows=[batch_current, batch_other],
        current=batch_current,
        counts={
            BATCH_A: {SHARD_STATUS_DONE: 3},
            BATCH_B: {SHARD_STATUS_DONE: 1, SHARD_STATUS_FAILED: 2},
        },
    )
    in_rows = await ac_startup_query.list_batches(
        sessions,
        reader,
        room_id=ROOM_A,
        rules=ExtractionRules(),
        should_include_source_range=False,
    )
    count_in.assert_awaited_once_with(session, [BATCH_A, BATCH_B])
    assert [item.shard_done for item in in_rows.items] == [3, 1]
    assert in_rows.current is in_rows.items[0]
    assert in_rows.is_stale is False

    outside_current = _startup_batch(
        BATCH_C, is_current=True, params_fingerprint="older-fp"
    )
    count_out = _patch_batch_queries(
        monkeypatch,
        batch_crud=ac_startup_batch_crud,
        shard_crud=ac_startup_shard_crud,
        rows=[batch_other],
        current=outside_current,
        counts={
            BATCH_B: {SHARD_STATUS_DONE: 1},
            BATCH_C: {SHARD_STATUS_DONE: 3},
        },
    )
    outside = await ac_startup_query.list_batches(
        sessions,
        reader,
        room_id=ROOM_A,
        rules=ExtractionRules(),
        should_include_source_range=False,
    )
    count_out.assert_awaited_once_with(session, [BATCH_B, BATCH_C])
    assert [item.shard_done for item in outside.items] == [1]
    assert outside.current is not None
    assert (outside.current.id, outside.current.shard_done) == (BATCH_C, 3)
    assert outside.is_stale is True

    count_empty = _patch_batch_queries(
        monkeypatch,
        batch_crud=ac_startup_batch_crud,
        shard_crud=ac_startup_shard_crud,
        rows=[],
        current=None,
        counts={},
    )
    empty = await ac_startup_query.list_batches(
        sessions,
        reader,
        room_id=ROOM_A,
        rules=ExtractionRules(),
        should_include_source_range=False,
    )
    count_empty.assert_awaited_once_with(session, [])
    assert (empty.items, empty.current, empty.coverage, empty.is_stale) == (
        [],
        None,
        [],
        False,
    )


async def test_list_shutdown_batches_batches_shard_counts_and_reuses_current(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关机批次列表批量查分片并复用或构造当前批次。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    sessions = _SingleSession(session)
    reader = MagicMock(spec=AcSourceReader)
    reader.timezone = TZ
    config = _configuration()
    rules = ShutdownExtractionRules()

    monkeypatch.setattr(room_crud, "get", AsyncMock(return_value=_room()))
    monkeypatch.setattr(
        ac_shutdown_query, "load_configuration", AsyncMock(return_value=config)
    )
    monkeypatch.setattr(
        ac_shutdown_episode_crud,
        "coverage",
        AsyncMock(return_value=[(["K01"], 4)]),
    )
    monkeypatch.setattr(
        ac_shutdown_shard_crud,
        "count_by_status",
        AsyncMock(side_effect=AssertionError("unexpected single count")),
    )

    batch_current = _shutdown_batch(BATCH_A, is_current=True)
    batch_other = _shutdown_batch(
        BATCH_B, status=BATCH_STATUS_RUNNING, is_current=False
    )
    count_in = _patch_batch_queries(
        monkeypatch,
        batch_crud=ac_shutdown_batch_crud,
        shard_crud=ac_shutdown_shard_crud,
        rows=[batch_current, batch_other],
        current=batch_current,
        counts={
            BATCH_A: {SHARD_STATUS_DONE: 3},
            BATCH_B: {SHARD_STATUS_DONE: 2, SHARD_STATUS_PENDING: 1},
        },
    )
    in_rows = await ac_shutdown_query.list_shutdown_batches(
        sessions,
        reader,
        room_id=ROOM_A,
        rules=rules,
        should_include_source_range=False,
    )
    count_in.assert_awaited_once_with(session, [BATCH_A, BATCH_B])
    assert [item.shard_done for item in in_rows.items] == [3, 2]
    assert in_rows.current is in_rows.items[0]

    outside_current = _shutdown_batch(BATCH_C, is_current=True)
    count_out = _patch_batch_queries(
        monkeypatch,
        batch_crud=ac_shutdown_batch_crud,
        shard_crud=ac_shutdown_shard_crud,
        rows=[batch_other],
        current=outside_current,
        counts={
            BATCH_B: {SHARD_STATUS_DONE: 0},
            BATCH_C: {SHARD_STATUS_DONE: 3},
        },
    )
    outside = await ac_shutdown_query.list_shutdown_batches(
        sessions,
        reader,
        room_id=ROOM_A,
        rules=rules,
        should_include_source_range=False,
    )
    count_out.assert_awaited_once_with(session, [BATCH_B, BATCH_C])
    assert [item.shard_done for item in outside.items] == [0]
    assert outside.current is not None
    assert (outside.current.id, outside.current.shard_done) == (BATCH_C, 3)

    count_empty = _patch_batch_queries(
        monkeypatch,
        batch_crud=ac_shutdown_batch_crud,
        shard_crud=ac_shutdown_shard_crud,
        rows=[],
        current=None,
        counts={},
    )
    empty = await ac_shutdown_query.list_shutdown_batches(
        sessions,
        reader,
        room_id=ROOM_A,
        rules=rules,
        should_include_source_range=False,
    )
    count_empty.assert_awaited_once_with(session, [])
    assert (empty.items, empty.current, empty.coverage) == ([], None, [])


async def test_rebuild_requests_use_room_require_and_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开/关机重算请求使用单次 require_and_lock 并透传缺失错误。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    session.add = MagicMock()
    require_lock = AsyncMock(return_value=ROOM_A)
    monkeypatch.setattr(room_crud, "require_and_lock", require_lock)
    monkeypatch.setattr(
        room_crud,
        "get",
        AsyncMock(side_effect=AssertionError("unexpected room_crud.get")),
    )
    monkeypatch.setattr(
        room_crud,
        "lock_configuration",
        AsyncMock(side_effect=AssertionError("unexpected lock_configuration")),
    )
    config = _configuration()
    window = TimeWindow(start=BASE, end=BASE + timedelta(days=5))

    monkeypatch.setattr(
        ac_startup_batch_crud, "find_running", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_startup_service, "load_configuration", AsyncMock(return_value=config)
    )
    monkeypatch.setattr(ac_startup_shard_crud, "seed", AsyncMock())
    monkeypatch.setattr(
        ac_startup_service, "commit_before_receipt", AsyncMock()
    )
    startup_plan = await ac_startup_service.request_rebuild(
        session,
        room_id=ROOM_A,
        window=window,
        rules=ExtractionRules(),
        timezone=TZ,
    )
    assert (startup_plan.batch.room_id, len(startup_plan.messages)) == (
        ROOM_A,
        1,
    )

    monkeypatch.setattr(
        ac_shutdown_batch_crud, "find_running", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_shutdown_service,
        "load_configuration",
        AsyncMock(return_value=config),
    )
    monkeypatch.setattr(ac_shutdown_shard_crud, "seed", AsyncMock())
    monkeypatch.setattr(
        ac_shutdown_service, "commit_before_receipt", AsyncMock()
    )
    shutdown_plan = await ac_shutdown_service.request_shutdown_rebuild(
        session,
        room_id=ROOM_A,
        window=window,
        rules=ShutdownExtractionRules(),
        timezone=TZ,
    )
    assert (shutdown_plan.batch.room_id, len(shutdown_plan.messages)) == (
        ROOM_A,
        1,
    )
    assert require_lock.await_count == 2

    monkeypatch.setattr(
        room_crud,
        "require_and_lock",
        AsyncMock(side_effect=RoomNotFound("房间不存在")),
    )
    with pytest.raises(RoomNotFound):
        await ac_startup_service.request_rebuild(
            session,
            room_id=ROOM_B,
            window=window,
            rules=ExtractionRules(),
            timezone=TZ,
        )
    with pytest.raises(RoomNotFound):
        await ac_shutdown_service.request_shutdown_rebuild(
            session,
            room_id=ROOM_B,
            window=window,
            rules=ShutdownExtractionRules(),
            timezone=TZ,
        )
