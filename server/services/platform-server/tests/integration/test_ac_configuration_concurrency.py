"""验证房间配置写入与快照抽取、重建任务之间的互斥契约。"""

import asyncio
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import (
    AbstractAsyncContextManager,
    AsyncExitStack,
    asynccontextmanager,
)
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from unit.source_fakes import FakeAcSource, full_shape

from lib.db import Database, PoolProfile
from lib.errors import Conflict
from platform_server.apps.hvac.crud import ac_startup_batch_crud, room_crud
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
    AcStartupBatch,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas import (
    AcDataBindingPutIn,
    AcUnitCreateIn,
    AcUnitRelocateIn,
    AcUnitUpdateIn,
    MetricLimitIn,
    MetricLimitsPutIn,
    TimeWindow,
)
from platform_server.apps.hvac.schemas.ac_compliance import (
    CompliancePolicyIn,
    WinterPeriodIn,
)
from platform_server.apps.hvac.services import (
    ac_compliance_service,
    ac_data_service,
    ac_unit_service,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_service import (
    request_rebuild,
)

WAIT_BUDGET_S = 30  # 并发互斥等待超时预算（秒）
WAIT_PROFILE = PoolProfile(  # 并发测试数据库连接超时配置
    statement_timeout_ms=WAIT_BUDGET_S * 1000,
    lock_timeout_ms=WAIT_BUDGET_S * 1000,
)


@dataclass(frozen=True)
class ConfigurationCase:
    """提交到独立事务、供并发读写的房间配置。"""

    database: Database
    workshop_id: uuid.UUID
    room_id: uuid.UUID
    other_room_id: uuid.UUID
    empty_room_id: uuid.UUID
    unit_id: uuid.UUID
    unbound_unit_id: uuid.UUID
    movable_unit_id: uuid.UUID


async def _seed_case(database: Database) -> ConfigurationCase:
    """预置配置并发测试所需的车间、房间与机组数据。

    Args: database。
    """
    async with database.session() as session:
        workshop = Workshop(name=f"配置并发{uuid.uuid4().hex}")
        session.add(workshop)
        await session.flush()
        rooms = [
            Room(workshop_id=workshop.id, name=name)
            for name in ("快照房间", "迁入来源", "空房间")
        ]
        session.add_all(rooms)
        await session.flush()
        room, other, empty = rooms
        units = [
            AcUnit(room_id=found.id, serial=uuid.uuid4().hex, name="被测空调")
            for found in (room, room, other)
        ]
        session.add_all(units)
        await session.flush()
        unit, unbound, movable = units
        session.add(
            AcDataBinding(
                ac_unit_id=unit.id, dataset="raw_minute", source_object="Before"
            )
        )
    return ConfigurationCase(
        database,
        workshop.id,
        room.id,
        other.id,
        empty.id,
        unit.id,
        unbound.id,
        movable.id,
    )


async def _clear_case(case: ConfigurationCase) -> None:
    """清理配置并发测试预置的全部数据。

    Args: case。
    """
    async with case.database.session() as session:
        room_ids = (case.room_id, case.other_room_id, case.empty_room_id)
        units = select(AcUnit.id).where(AcUnit.room_id.in_(room_ids))
        await session.execute(
            delete(AcDataBinding).where(AcDataBinding.ac_unit_id.in_(units))
        )
        await session.execute(
            delete(AcMetricLimit).where(AcMetricLimit.ac_unit_id.in_(units))
        )
        await session.execute(
            delete(AcStartupBatch).where(AcStartupBatch.room_id.in_(room_ids))
        )
        await session.execute(
            delete(AcUnit).where(AcUnit.room_id.in_(room_ids))
        )
        await session.execute(delete(Room).where(Room.id.in_(room_ids)))
        await session.execute(
            delete(Workshop).where(Workshop.id == case.workshop_id)
        )


@pytest.fixture
async def configuration_case(
    db_session: AsyncSession,
) -> AsyncIterator[ConfigurationCase]:
    """提供独立配置并发测试环境并在结束后清理资源。

    Args: db_session。
    """
    database = Database(
        dsn=db_session.get_bind().engine.url.render_as_string(
            hide_password=False
        ),
        profile=WAIT_PROFILE,
        search_path="platform",
    )
    case = await _seed_case(database)
    try:
        yield case
    finally:
        await _clear_case(case)
        await database.dispose()


def _complete_limits() -> list[MetricLimitIn]:
    """构造一组完整的温湿度达标范围输入。"""
    return [
        MetricLimitIn(
            metric=metric,
            lower_limit=Decimal(lower),
            upper_limit=Decimal(upper),
        )
        for metric, lower, upper in (
            ("workshop_temp_avg", "20", "25"),
            ("workshop_humidity_avg", "40", "60"),
        )
    ]


async def _write_members(
    session: AsyncSession, case: ConfigurationCase, operation: str
) -> None:
    """按操作类型执行房间机组成员变更。

    Args: session, case, operation。
    """
    if operation in {"new_member", "new_empty_member"}:
        target = (
            case.empty_room_id
            if operation == "new_empty_member"
            else case.room_id
        )
        await ac_unit_service.create_ac_unit(
            session,
            payload=AcUnitCreateIn(
                room_id=target, serial=uuid.uuid4().hex, name="新增成员"
            ),
        )
    elif operation == "move_member":
        await ac_unit_service.update_ac_unit(
            session,
            ac_unit_id=case.movable_unit_id,
            payload=AcUnitUpdateIn(room_id=case.room_id),
        )
    elif operation == "bulk_move_member":
        await ac_unit_service.relocate_ac_units(
            session,
            payload=AcUnitRelocateIn(
                room_id=case.room_id, ac_unit_ids=[case.movable_unit_id]
            ),
        )
    elif operation == "rename_member":
        await ac_unit_service.update_ac_unit(
            session,
            ac_unit_id=case.unit_id,
            payload=AcUnitUpdateIn(serial=uuid.uuid4().hex),
        )
    else:
        assert operation == "delete_member"
        await ac_unit_service.delete_ac_unit(
            session, ac_unit_id=case.unbound_unit_id
        )


async def _apply_change(
    session: AsyncSession, case: ConfigurationCase, operation: str
) -> None:
    """按操作类型应用配置变更。

    Args: session, case, operation。
    """
    if operation == "binding_delete":
        await ac_data_service.delete_binding(
            session, ac_unit_id=case.unit_id, dataset="raw_minute"
        )
    elif operation == "limits":
        await ac_data_service.put_metric_limits(
            session,
            ac_unit_id=case.unit_id,
            payload=MetricLimitsPutIn(items=_complete_limits()),
        )
    elif operation == "policy":
        await ac_compliance_service.put_policy(
            session,
            case.unit_id,
            CompliancePolicyIn(
                winter_period=WinterPeriodIn(start="11-15", end="03-15"),
                non_winter=_complete_limits(),
                winter=_complete_limits(),
            ),
            timezone="Asia/Shanghai",
        )
    else:
        await _write_members(session, case, operation)


@dataclass
class BindingSessions:
    """暴露待执行配置写入操作的测试会话管理器。"""

    database: Database
    ready: asyncio.Future[int]
    has_read_configuration: bool = False

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """打开测试会话并在写入阶段上报会话标识。"""
        async with self.database.session() as session:
            if self.has_read_configuration:
                await _identify(session, self.ready)
            self.has_read_configuration = True
            yield session


async def _identify(session: AsyncSession, ready: asyncio.Future[int]) -> None:
    """记录当前会话标识并通知观察者开始核查。

    Args: session, ready。
    """
    process_id = await session.scalar(text("SELECT pg_backend_pid()"))
    assert isinstance(process_id, int)
    ready.set_result(process_id)


async def _write_configuration(
    case: ConfigurationCase, ready: asyncio.Future[int], operation: str
) -> None:
    """发起指定类型的配置写入操作。

    Args: case, ready, operation。
    """
    if operation == "binding_update":
        source = FakeAcSource(columns={"After": full_shape()})
        await ac_data_service.put_binding(
            BindingSessions(case.database, ready),
            AcSourceReader(source=source, timezone="Asia/Shanghai"),
            ac_unit_id=case.unit_id,
            dataset="raw_minute",
            payload=AcDataBindingPutIn(source_object="After"),
        )
        return
    async with case.database.session() as session:
        await _identify(session, ready)
        await _apply_change(session, case, operation)


async def _require_waiting(
    observer: AsyncSession, writer: asyncio.Task[None], process_id: int
) -> None:
    """断言指定写入任务正在等待前置快照释放。

    Args: observer, writer, process_id。
    """
    async with asyncio.timeout(WAIT_BUDGET_S):
        while not writer.done():
            blocked = await observer.scalar(
                text("SELECT cardinality(pg_blocking_pids(:process_id)) > 0"),
                {"process_id": process_id},
            )
            if blocked:
                return
    await writer
    pytest.fail("配置写入越过了终态快照的事务边界")


async def test_concurrency_sessions_outlast_runner_stalls(
    configuration_case: ConfigurationCase,
) -> None:
    """验证并发测试会话的超时配置满足预期预算。

    Args: configuration_case。
    """
    async with configuration_case.database.session() as session:
        budget = await session.scalar(
            text(
                "SELECT extract(epoch FROM "
                "current_setting('statement_timeout')::interval)"
            )
        )
    assert budget == WAIT_BUDGET_S


@pytest.mark.parametrize(
    "operation",
    [
        "binding_update",
        "binding_delete",
        "new_member",
        "new_empty_member",
        "move_member",
        "bulk_move_member",
        "rename_member",
        "delete_member",
        "limits",
        "policy",
    ],
)
async def test_configuration_changes_wait_for_final_snapshot(
    configuration_case: ConfigurationCase, operation: str
) -> None:
    """验证各类配置变更需等待终态快照结束后才能生效。

    Args: configuration_case, operation。
    """
    case = configuration_case
    ready: asyncio.Future[int] = asyncio.get_running_loop().create_future()
    room_id = (
        case.empty_room_id if operation == "new_empty_member" else case.room_id
    )
    async with case.database.session() as observer:
        await observer.connection()
        async with case.database.session() as snapshot:
            before = await load_configuration(
                snapshot,
                room_id,
                timezone="Asia/Shanghai",
                rules=ExtractionRules(),
                should_lock_units=True,
            )
            writer = asyncio.create_task(
                _write_configuration(case, ready, operation)
            )
            try:
                await _require_waiting(observer, writer, await ready)
            finally:
                await snapshot.commit()
                await writer
    async with case.database.session() as session:
        after = await load_configuration(
            session, room_id, timezone="Asia/Shanghai", rules=ExtractionRules()
        )
        assert before.fingerprint() != after.fingerprint()


async def test_unit_relocation_while_waiting_rejects_configuration_write(
    configuration_case: ConfigurationCase,
) -> None:
    """验证等待期间机组迁出后原配置写入被冲突拒绝。

    Args: configuration_case。
    """
    case = configuration_case
    ready: asyncio.Future[int] = asyncio.get_running_loop().create_future()
    async with case.database.session() as observer:
        await observer.connection()
        async with case.database.session() as mover:
            await room_crud.lock_configuration(mover, frozenset({case.room_id}))
            writer = asyncio.create_task(
                _write_configuration(case, ready, "binding_delete")
            )
            try:
                await _require_waiting(observer, writer, await ready)
                await ac_unit_service.update_ac_unit(
                    mover,
                    ac_unit_id=case.unit_id,
                    payload=AcUnitUpdateIn(room_id=case.other_room_id),
                )
            finally:
                await mover.commit()
                with pytest.raises(Conflict, match="所属房间已变化"):
                    await writer
    async with case.database.session() as session:
        bindings = await ac_data_service.list_bindings(
            session, ac_unit_id=case.unit_id
        )
        assert bindings.items[0].source_object == "Before"


@dataclass
class ObserverTeardown:
    """控制观察阶段会话在退出前等待验证断言完成。"""

    open_session: Callable[[], AbstractAsyncContextManager[AsyncSession]]
    wait_until_blocked: Callable[
        [AsyncSession, asyncio.Task[None], int], Awaitable[None]
    ]
    observing: ContextVar[bool] = field(
        default_factory=lambda: ContextVar(
            "configuration_observer", default=False
        )
    )
    observed_sessions: set[int] = field(default_factory=set)
    reached: asyncio.Event = field(default_factory=asyncio.Event)
    release: asyncio.Event = field(default_factory=asyncio.Event)

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """打开会话并在观察阶段结束前按信号挂起退出。"""
        is_observing = self.observing.get()
        async with self.open_session() as session:
            yield session
            if is_observing or id(session) in self.observed_sessions:
                self.reached.set()
                await self.release.wait()

    async def require_waiting(
        self,
        observer: AsyncSession,
        writer: asyncio.Task[None],
        process_id: int,
    ) -> None:
        """记录观察会话并转发等待状态检查。

        Args: observer, writer, process_id。
        """
        self.observed_sessions.add(id(observer))
        token = self.observing.set(True)
        try:
            await self.wait_until_blocked(observer, writer, process_id)
        finally:
            self.observing.reset(token)


async def _warm_observation_sessions(
    open_session: Callable[[], AbstractAsyncContextManager[AsyncSession]],
) -> None:
    """预热并发观察所需的会话集合。

    Args: open_session。
    """
    async with AsyncExitStack() as ready:
        for _ in range(3):
            session = await ready.enter_async_context(open_session())
            await session.connection()


async def test_snapshot_and_writer_finish_before_observer_teardown(
    configuration_case: ConfigurationCase, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证快照与写入操作均在观察会话退出前完成并提交。

    Args: configuration_case, monkeypatch。
    """
    case = configuration_case
    delayed = ObserverTeardown(case.database.session, _require_waiting)
    monkeypatch.setattr(case.database, "session", delayed.session)
    monkeypatch.setattr(f"{__name__}._require_waiting", delayed.require_waiting)
    async with delayed.open_session() as verification:
        await verification.connection()
        await _warm_observation_sessions(delayed.open_session)
        protocol = asyncio.create_task(
            test_configuration_changes_wait_for_final_snapshot(
                case, "binding_delete"
            )
        )
        try:
            async with asyncio.timeout(WAIT_BUDGET_S):
                await delayed.reached.wait()
            binding = await verification.scalar(
                select(AcDataBinding).where(
                    AcDataBinding.ac_unit_id == case.unit_id
                )
            )
            assert binding is None
        finally:
            delayed.release.set()
            await protocol


async def _rebuild(case: ConfigurationCase, ready: asyncio.Future[int]) -> None:
    """发起测试房间的重建请求并上报会话标识。

    Args: case, ready。
    """
    async with case.database.session() as session:
        process_id = await session.scalar(text("SELECT pg_backend_pid()"))
        assert isinstance(process_id, int)
        ready.set_result(process_id)
        await request_rebuild(
            session,
            room_id=case.room_id,
            window=TimeWindow(
                start=datetime(2026, 1, 1, tzinfo=UTC),
                end=datetime(2026, 2, 1, tzinfo=UTC),
            ),
            rules=ExtractionRules(),
            timezone="Asia/Shanghai",
        )


async def test_a_rebuild_waits_for_the_room_lock(
    configuration_case: ConfigurationCase,
) -> None:
    """验证同一房间的重建请求会等待当前配置占有期结束。

    Args: configuration_case。
    """
    case = configuration_case
    ready: asyncio.Future[int] = asyncio.get_running_loop().create_future()
    async with case.database.session() as observer:
        await observer.connection()
        async with case.database.session() as holder:
            await room_crud.lock_configuration(
                holder, frozenset({case.room_id}), should_share=True
            )
            rebuild = asyncio.create_task(_rebuild(case, ready))
            try:
                await _require_waiting(observer, rebuild, await ready)
            finally:
                await holder.commit()
                await rebuild
    async with case.database.session() as session:
        running = await ac_startup_batch_crud.find_running(
            session, case.room_id
        )
    assert running is not None
