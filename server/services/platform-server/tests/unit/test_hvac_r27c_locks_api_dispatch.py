"""验证关机当前批次行锁、共享路由筛选与人工排除权限依赖以及派发发布契约。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.routing import APIRoute
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import Select

from lib.auth import CallerContext
from lib.stream import StreamLike
from platform_server.apps.hvac import crud as hvac_crud
from platform_server.apps.hvac.api import ac_shutdowns, ac_startups
from platform_server.apps.hvac.api._episode_filters import (
    comparison_filters,
    prediction_filter_parts,
)
from platform_server.apps.hvac.crud import ac_dispatch as crud_ac_dispatch
from platform_server.apps.hvac.crud.ac_dispatch import PendingDispatch
from platform_server.apps.hvac.deps import get_caller
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownExclusion,
    AcStartupExclusion,
)
from platform_server.apps.hvac.schemas import StartupExclusionIn
from platform_server.apps.hvac.services import (
    ac_dispatch,
    ac_shutdown_daily,
    ac_shutdown_service,
    ac_startup_service,
)
from platform_server.apps.hvac.services._episode_common import ComparisonFilters
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    SHUTDOWN_LOGIC_VERSION,
    ShutdownExtractionRules,
    shutdown_fingerprint,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
    PREDICTION_SOURCE_RECORDED,
)
from unit.source_fakes import FakeAcSource

ROOM_ID = uuid.UUID("01960000-0000-7000-8000-000000000101")  # 测试房间标识
BATCH_ID = uuid.UUID("01960000-0000-7000-8000-000000000102")  # 测试批次标识
VERSION_A = uuid.UUID("01960000-0000-7000-8000-000000000201")  # 测试模型版本甲
DISPATCH_ID = uuid.UUID("01960000-0000-7000-8000-000000000301")  # 派发记录标识
LEASE_TOKEN = uuid.UUID("01960000-0000-7000-8000-000000000302")  # 租约令牌标识
BASE_TIME = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)  # 基准测试时刻
TRACEPARENT = (  # 测试链路追踪头
    "00-1234567890abcdef1234567890abcdef-1234567890abcdef-01"
)


async def test_shutdown_batch_find_current_applies_for_update_when_locked() -> (
    None
):
    """验证关机当前批次查询按 should_lock 参数决定是否施加行锁。"""
    captured: list[str] = []

    async def execute(statement: Select[tuple[AcShutdownBatch]]) -> MagicMock:
        """记录编译后的 PostgreSQL SQL 并返回空结果。Args: statement。"""
        compiled = statement.compile(dialect=postgresql.dialect())
        captured.append(str(compiled))
        result = MagicMock()
        result.scalar_one_or_none.return_value = None
        return result

    session = MagicMock(spec=AsyncSession)
    session.execute = AsyncMock(side_effect=execute)

    await hvac_crud.ac_shutdown_batch_crud.find_current(session, ROOM_ID)
    await hvac_crud.ac_shutdown_batch_crud.find_current(
        session, ROOM_ID, should_lock=True
    )

    assert "FOR UPDATE" not in captured[0]
    assert "FOR UPDATE" in captured[1]


async def test_append_shutdown_day_locks_current_batch_in_write_transaction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关机日增量写事务对当前批次加行锁。Args: monkeypatch。"""
    rules = ShutdownExtractionRules()
    startup_rules = ExtractionRules()
    config = RoomConfiguration(
        units=(),
        members=(),
        timezone="Asia/Shanghai",
        rules_fingerprint=startup_rules.fingerprint(),
        rules=startup_rules,
    )
    batch = AcShutdownBatch(
        id=BATCH_ID,
        room_id=ROOM_ID,
        status=BATCH_STATUS_READY,
        is_current=True,
        params_fingerprint=shutdown_fingerprint(config, rules),
        logic_version=SHUTDOWN_LOGIC_VERSION,
        window_start=BASE_TIME,
        window_end=BASE_TIME,
        shard_total=1,
        episode_count=0,
        unmatched_exclusion_count=0,
        configuration_snapshot=config.snapshot(),
    )
    find_current_calls: list[bool] = []

    async def fake_find_current(
        _session: AsyncSession,
        _room_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> AcShutdownBatch:
        """记录加锁参数并返回测试批次。

        Args: _session, _room_id, should_lock。
        """
        find_current_calls.append(should_lock)
        return batch

    class _FakeSessions:
        """提供异步上下文会话的测试替身。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """产出模拟数据库会话。"""
            yield AsyncMock(spec=AsyncSession)

    patches = (
        (hvac_crud.ac_shutdown_batch_crud, "find_current", fake_find_current),
        (
            ac_shutdown_daily,
            "load_configuration",
            AsyncMock(return_value=config),
        ),
        (
            ac_shutdown_daily,
            "extract_shutdown_window",
            AsyncMock(return_value=[]),
        ),
        (
            ac_shutdown_daily,
            "resolve_shutdown_predictions",
            AsyncMock(return_value={}),
        ),
        (
            hvac_crud.ac_shutdown_episode_crud,
            "replace_window",
            AsyncMock(return_value=0),
        ),
        (
            hvac_crud.ac_shutdown_episode_crud,
            "count_by_batch",
            AsyncMock(return_value=0),
        ),
        (ac_shutdown_daily, "persist_new_shutdown_predictions", AsyncMock()),
    )
    for target, member, value in patches:
        monkeypatch.setattr(target, member, value)

    reader = AcSourceReader(source=FakeAcSource(), timezone="Asia/Shanghai")
    context = ShutdownExtractionContext(
        reader=reader, rules=rules, max_rows=100
    )
    sessions: Sessions = _FakeSessions()
    result = await ac_shutdown_daily.append_shutdown_day(
        sessions,
        context,
        room_id=ROOM_ID,
        day=date(2026, 8, 12),
        timezone="Asia/Shanghai",
    )

    assert result.outcome == ac_shutdown_daily.DAILY_RUN_APPENDED
    assert find_current_calls == [False, True]


async def test_shared_api_filters_and_exclusion_routes_use_manager_dep(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证共享路由筛选依赖与人工排除接口单用 ManageDep 传递用户名。

    Args: monkeypatch。
    """
    parts = prediction_filter_parts(
        prediction_source=PREDICTION_SOURCE_RECORDED,
        model_version_id=VERSION_A,
        started_at_gte=BASE_TIME,
        started_at_lt=BASE_TIME + timedelta(hours=2),
    )
    startup_page = ac_startups.episode_filters(
        pred=parts,
        outcome=OUTCOME_USABLE,
        running_set="K02,K01",
        should_include_excluded=False,
        has_prediction=True,
    )
    shutdown_page = ac_shutdowns.shutdown_episode_filters(
        pred=parts,
        outcome=SHUTDOWN_OUTCOME_USABLE,
        running_set="K01",
        should_include_excluded=True,
        has_prediction=False,
    )
    assert (
        startup_page.running_set,
        startup_page.prediction_source,
        startup_page.should_include_excluded,
        startup_page.has_prediction,
    ) == (("K01", "K02"), PREDICTION_SOURCE_RECORDED, False, True)
    assert (shutdown_page.outcome, shutdown_page.has_prediction) == (
        SHUTDOWN_OUTCOME_USABLE,
        False,
    )
    assert comparison_filters(
        pred=parts, running_set="K02,K01"
    ) == ComparisonFilters(
        running_set=("K01", "K02"),
        prediction_source=PREDICTION_SOURCE_RECORDED,
        model_version_id=VERSION_A,
        started_at_gte=BASE_TIME,
        started_at_lt=BASE_TIME + timedelta(hours=2),
    )

    routes = [
        item
        for item in (*ac_startups.router.routes, *ac_shutdowns.router.routes)
        if isinstance(item, APIRoute)
    ]
    for path in (
        "/api/v1/platform/rooms/{room_id}/startup-exclusions/{started_at}",
        "/api/v1/platform/rooms/{room_id}/shutdown-exclusions/{started_at}",
    ):
        route = next(
            item
            for item in routes
            if item.path == path and "PUT" in (item.methods or set())
        )
        assert get_caller not in {
            dep.call for dep in route.dependant.dependencies
        }

    manager = CallerContext(
        user_id=uuid.uuid4(),
        username="ops-manager",
        role="admin",
        permissions=frozenset({"ac:manage"}),
    )
    session = AsyncMock(spec=AsyncSession)
    payload = StartupExclusionIn(reason="设备检修")
    exclusion_fields = {
        "id": uuid.uuid4(),
        "room_id": ROOM_ID,
        "started_at": BASE_TIME,
        "reason": "设备检修",
        "excluded_by": "ops-manager",
        "created_at": BASE_TIME,
    }
    cases = (
        (
            ac_startup_service,
            "put_exclusion",
            AcStartupExclusion(**exclusion_fields),
            ac_startups.put_startup_exclusion,
        ),
        (
            ac_shutdown_service,
            "put_shutdown_exclusion",
            AcShutdownExclusion(**exclusion_fields),
            ac_shutdowns.put_shutdown_exclusion,
        ),
    )
    for service_module, member, record, handler in cases:
        put_mock = AsyncMock(return_value=record)
        monkeypatch.setattr(service_module, member, put_mock)
        response = await handler(
            room_id=ROOM_ID,
            started_at=BASE_TIME,
            payload=payload,
            session=session,
            manager=manager,
        )
        assert response.data is not None
        assert response.data.excluded_by == "ops-manager"
        assert put_mock.await_args.kwargs["excluded_by"] == "ops-manager"


async def test_ac_dispatch_publish_one_skips_second_verification_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证任务投递在认领后直接发布，不再开启二次租约核验会话。

    Args: monkeypatch。
    """
    assert not hasattr(crud_ac_dispatch, "is_current")
    session_opens = 0

    class _CountingSessions:
        """统计事务打开次数的异步会话工厂测试替身。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """累加会话打开次数并产出模拟会话。"""
            nonlocal session_opens
            session_opens += 1
            yield AsyncMock(spec=AsyncSession)

    attempt = PendingDispatch(
        id=DISPATCH_ID,
        token=LEASE_TOKEN,
        kind=ac_dispatch.SHARD,
        fields={"traceparent": TRACEPARENT},
    )
    stream = AsyncMock(spec=StreamLike)
    mark_mock = AsyncMock()
    monkeypatch.setattr(
        crud_ac_dispatch, "claim_dispatch", AsyncMock(return_value=attempt)
    )
    monkeypatch.setattr(crud_ac_dispatch, "mark_published", mark_mock)

    published = await ac_dispatch._publish_one(
        _CountingSessions(),
        stream,
        {ac_dispatch.SHARD: "hvac:shards"},
        (DISPATCH_ID,),
    )
    assert (published, session_opens) == (True, 2)
    stream.publish.assert_awaited_once_with("hvac:shards", attempt.fields)
    mark_mock.assert_awaited_once()

    session_opens = 0
    monkeypatch.setattr(
        crud_ac_dispatch, "claim_dispatch", AsyncMock(return_value=None)
    )
    result = await ac_dispatch._publish_one(
        _CountingSessions(), stream, {ac_dispatch.SHARD: "hvac:shards"}, None
    )
    assert (result, session_opens) == (False, 1)

    missing_trace = PendingDispatch(
        id=DISPATCH_ID, token=LEASE_TOKEN, kind=ac_dispatch.SHARD, fields={}
    )
    monkeypatch.setattr(
        crud_ac_dispatch,
        "claim_dispatch",
        AsyncMock(return_value=missing_trace),
    )
    with pytest.raises(ValueError, match="traceparent"):
        await ac_dispatch._publish_one(
            _CountingSessions(),
            stream,
            {ac_dispatch.SHARD: "hvac:shards"},
            None,
        )
