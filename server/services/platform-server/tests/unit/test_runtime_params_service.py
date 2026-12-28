"""验证运行参数服务单查单验、分组锁委托、提交后通知与依赖收口契约。"""

import uuid
from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from lib.auth import CallerContext
from lib.errors import ValidationFailed
from lib.web import create_app
from platform_server import deps as platform_deps
from platform_server.apps.runtime_params import deps as runtime_params_deps
from platform_server.apps.runtime_params.api import ROUTERS
from platform_server.apps.runtime_params.crud import (
    OverrideWrite,
    override_crud,
)
from platform_server.apps.runtime_params.errors import RuntimeParamUnknown
from platform_server.apps.runtime_params.models import RuntimeParamOverride
from platform_server.apps.runtime_params.schemas import RuntimeParamWriteIn
from platform_server.apps.runtime_params.services import param_service
from platform_server.container import Container
from platform_server.settings import API_PREFIX, DB_SCHEMA, Settings
from unit.test_runtime_params_catalog import build_settings

FIXED_TIME = datetime(2026, 8, 15, 6, 30, 0, 123456, tzinfo=UTC)  # 固定写入时刻
USER_ID = uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa6")  # 测试调用者标识


class _RecordingSession:
    """记录事务刷写与提交顺序的轻量异步会话替身。"""

    def __init__(self, events: list[str], *, rowcount: int | None = 0) -> None:
        """初始化会话事件记录列表与默认删除计数。Args: events, rowcount。"""
        self.events = events
        self.rowcount = rowcount

    async def flush(self) -> None:
        """记录会话 flush 调用事件。"""
        self.events.append("flush")

    async def commit(self) -> None:
        """记录会话 commit 调用事件。"""
        self.events.append("commit")

    async def execute(self, _statement: Any) -> Any:
        """返回带指定受影响行数的执行结果替身。Args: _statement。"""
        self.events.append("execute")
        return SimpleNamespace(rowcount=self.rowcount)


class _RecordingNotifier:
    """记录采集计划变更通知事件的广播器替身。"""

    def __init__(self, events: list[str]) -> None:
        """初始化通知事件记录列表。Args: events。"""
        self.events = events

    async def notify(self, *, reason: str) -> None:
        """记录广播通知及其原因。Args: reason。"""
        self.events.append(f"notify:{reason}")


def _caller(
    username: str = "操作员",
    permissions: frozenset[str] = frozenset(),
) -> CallerContext:
    """构造测试用调用者上下文。Args: username, permissions。"""
    return CallerContext(
        user_id=USER_ID,
        username=username,
        role="operator",
        permissions=permissions,
    )


def _as_session(fake: _RecordingSession) -> AsyncSession:
    """将轻量会话替身收敛为异步会话类型。Args: fake。"""
    return cast("AsyncSession", fake)


def _row(
    section: str,
    key: str,
    value: Any,
    *,
    previous: Any = None,
    actor: str = "prev-user",
    actor_name: str | None = "前序操作员",
    updated_at: datetime = FIXED_TIME,
) -> RuntimeParamOverride:
    """构造脱管状态的运行参数覆盖记录。

    Args: section, key, value, previous, actor, actor_name, updated_at。
    """
    return RuntimeParamOverride(
        section=section,
        key=key,
        value_json=value,
        previous_value_json=previous,
        updated_by=actor,
        updated_by_name=actor_name,
        updated_by_name_at=updated_at if actor_name is not None else None,
        updated_at=updated_at,
    )


def _stub_crud(
    monkeypatch: pytest.MonkeyPatch,
    *,
    events: list[str],
    rows: list[RuntimeParamOverride] | None = None,
    removed_count: int = 1,
) -> tuple[list[OverrideWrite], list[tuple[str, str]]]:
    """为运行参数 CRUD 与事务锁挂载可观测替身。

    Args: monkeypatch, events, rows, removed_count。
    """
    upserts: list[OverrideWrite] = []
    removals: list[tuple[str, str]] = []
    initial = list(rows or ())

    async def fake_acquire(
        _session: AsyncSession, lock_key: str, *, schema: str | None = None
    ) -> bool:
        """记录分组锁获取顺序。Args: _session, lock_key, schema。"""
        events.append(f"lock:{lock_key}:{schema}")
        return True

    async def fake_list_section(
        _session: AsyncSession, section: str
    ) -> list[RuntimeParamOverride]:
        """记录查询事件并返回预置覆盖行。Args: _session, section。"""
        events.append(f"select:{section}")
        return list(initial)

    async def fake_write_time(_session: AsyncSession) -> datetime:
        """返回固定写入时刻。Args: _session。"""
        events.append("write_time")
        return FIXED_TIME

    async def fake_upsert(_session: AsyncSession, write: OverrideWrite) -> None:
        """记录覆盖写入事件与快照。Args: _session, write。"""
        events.append(f"upsert:{write.section}.{write.key}")
        upserts.append(write)

    async def fake_remove(
        _session: AsyncSession, *, section: str, key: str
    ) -> None:
        """记录单项删除事件。Args: _session, section, key。"""
        events.append(f"remove:{section}.{key}")
        removals.append((section, key))

    async def fake_remove_section(_session: AsyncSession, section: str) -> int:
        """记录分组删除事件并返回受影响行数。Args: _session, section。"""
        events.append(f"remove_section:{section}")
        return removed_count

    monkeypatch.setattr(param_service, "acquire_tx_lock", fake_acquire)
    monkeypatch.setattr(override_crud, "list_section", fake_list_section)
    monkeypatch.setattr(override_crud, "write_time", fake_write_time)
    monkeypatch.setattr(override_crud, "upsert", fake_upsert)
    monkeypatch.setattr(override_crud, "remove", fake_remove)
    monkeypatch.setattr(override_crud, "remove_section", fake_remove_section)
    return upserts, removals


def _build_route_app(
    settings: Settings,
    session: _RecordingSession,
    notifier: _RecordingNotifier,
    caller: CallerContext,
) -> Any:
    """构造挂载全部运行参数路由且注入假依赖的测试应用。

    Args: settings, session, notifier, caller。
    """
    app = create_app(
        title="Runtime Params Test",
        prefix=API_PREFIX,
        routers=ROUTERS,
    )
    fake_container = cast(
        "Container",
        SimpleNamespace(settings=settings, plan_notifier=notifier),
    )

    async def override_session() -> AsyncSession:
        """返回测试用记录会话替身。"""
        return _as_session(session)

    def override_container() -> Container:
        """返回测试用轻量容器替身。"""
        return fake_container

    def override_caller() -> CallerContext:
        """返回测试用已鉴权调用者上下文。"""
        return caller

    app.dependency_overrides[platform_deps.get_session] = override_session
    app.dependency_overrides[platform_deps.get_container] = override_container
    app.dependency_overrides[platform_deps.get_caller] = override_caller
    return app


def test_get_settings_is_unified_in_service_deps_and_reexported() -> None:
    """验证 get_settings 收口于服务级依赖并移除零调用死依赖。"""
    assert platform_deps.get_settings is runtime_params_deps.get_settings
    assert "get_settings" in platform_deps.__all__
    assert "get_settings" in runtime_params_deps.__all__
    assert "get_timeseries_session" not in platform_deps.__all__
    assert not hasattr(platform_deps, "get_timeseries_session")
    settings = build_settings()
    fake_container = cast("Container", SimpleNamespace(settings=settings))
    assert platform_deps.get_settings(fake_container) is settings


async def test_lock_group_delegates_to_acquire_tx_lock_with_platform_schema(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证参数分组锁统一委托给 lib.db.acquire_tx_lock。

    Args: monkeypatch。
    """
    calls: list[tuple[str, str | None]] = []

    async def fake_acquire(
        _session: AsyncSession, lock_key: str, *, schema: str | None = None
    ) -> bool:
        """记录事务锁调用参数。Args: _session, lock_key, schema。"""
        calls.append((lock_key, schema))
        return True

    monkeypatch.setattr(param_service, "acquire_tx_lock", fake_acquire)
    await param_service._lock_group(_as_session(_RecordingSession([])), "hvac")
    assert calls == [("platform:runtime-params:hvac", DB_SCHEMA)]


async def test_write_section_hvac_single_select_single_validation_and_fidelity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证暖通分组写入仅单次查询、单轮校验、保留互斥锁并精准组装出参。

    Args: monkeypatch。
    """
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    existing = _row("hvac", "acstartup_max_rows", 42000, previous=60000)
    upserts, _ = _stub_crud(monkeypatch, events=events, rows=[existing])
    validated_keys: list[str] = []
    apply_calls = 0
    real_validated = param_service.validated
    real_apply = param_service._apply

    def spy_validated(spec: Any, value: Any) -> Any:
        """记录校验过的参数键并转交真实校验。Args: spec, value。"""
        validated_keys.append(spec.key)
        return real_validated(spec, value)

    def spy_apply(base: Settings, values: dict[str, Any]) -> Settings:
        """记录跨字段应用校验调用次数。Args: base, values。"""
        nonlocal apply_calls
        apply_calls += 1
        return real_apply(base, values)

    monkeypatch.setattr(param_service, "validated", spy_validated)
    monkeypatch.setattr(param_service, "_apply", spy_apply)

    result = await param_service.write_section(
        _as_session(session),
        settings=settings,
        section="hvac",
        payload=RuntimeParamWriteIn(values={"acpublish_interval_s": 90.0}),
        caller=_caller("张工"),
        scope=("hvac",),
    )

    assert validated_keys == ["acpublish_interval_s"]
    assert apply_calls == 1
    assert events == [
        f"lock:platform:runtime-params:hvac:{DB_SCHEMA}",
        "select:hvac",
        "write_time",
        "upsert:hvac.acpublish_interval_s",
        "flush",
    ]
    assert len(upserts) == 1
    by_key = {item.key: item for item in result}
    updated = by_key["acpublish_interval_s"]
    assert updated.value == 90.0
    assert updated.previous_value == settings.acpublish_interval_s
    assert updated.is_overridden is True
    assert updated.updated_at == FIXED_TIME
    assert updated.updated_by == str(USER_ID)
    assert updated.updated_by_name == "张工"
    sibling = by_key["acstartup_max_rows"]
    assert sibling.value == 42000
    assert sibling.previous_value == 60000
    assert sibling.is_overridden is True
    assert sibling.updated_by_name == "前序操作员"


async def test_write_section_modeling_rejects_invalid_budget_before_upsert(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证建模分组违反预算约束时在落库前拒绝写入。Args: monkeypatch。"""
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    upserts, _ = _stub_crud(monkeypatch, events=events)

    with pytest.raises(ValidationFailed) as exc_info:
        await param_service.write_section(
            _as_session(session),
            settings=settings,
            section="modeling",
            payload=RuntimeParamWriteIn(values={"modeling_stale_minutes": 1}),
            caller=_caller(),
        )
    assert exc_info.value.details[0].field == "values.modeling_stale_minutes"
    assert upserts == []
    assert "flush" not in events


@pytest.mark.parametrize(
    ("section", "values"),
    [
        ("report", {"report_schedule_enabled": True}),
        ("live", {"collect_live_max_points": 2048}),
    ],
)
async def test_write_section_report_and_live_skip_settings_rebuild(
    monkeypatch: pytest.MonkeyPatch,
    section: str,
    values: dict[str, Any],
) -> None:
    """验证无跨字段约束的 report 与 live 分组跳过全量 Settings 重建。

    Args: monkeypatch, section, values。
    """
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    _stub_crud(monkeypatch, events=events)

    def forbid_apply(*_args: object, **_kwargs: object) -> Settings:
        """在无跨字段分组被误调时立即失败。Args: _args, _kwargs。"""
        raise AssertionError("report 与 live 分组不应触发全量 Settings 重建")

    monkeypatch.setattr(param_service, "_apply", forbid_apply)

    result = await param_service.write_section(
        _as_session(session),
        settings=settings,
        section=section,
        payload=RuntimeParamWriteIn(values=values),
        caller=_caller(""),
        scope=(section,),
    )

    assert events.count(f"select:{section}") == 1
    assert f"lock:platform:runtime-params:{section}:{DB_SCHEMA}" in events
    by_key = {item.key: item for item in result}
    for key, expected in values.items():
        assert by_key[key].value == expected
        assert by_key[key].is_overridden is True
        assert by_key[key].updated_by == str(USER_ID)
        assert by_key[key].updated_by_name is None


async def test_write_section_back_to_default_removes_row_without_write_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证写回默认值时移除覆盖行且不额外查询数据库写入时间。

    Args: monkeypatch。
    """
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    existing = _row("dashboard", "publish_window_ms", 1500, previous=2000)
    upserts, removals = _stub_crud(monkeypatch, events=events, rows=[existing])

    result = await param_service.write_section(
        _as_session(session),
        settings=settings,
        section="dashboard",
        payload=RuntimeParamWriteIn(
            values={"publish_window_ms": settings.publish_window_ms}
        ),
        caller=_caller(),
    )

    assert removals == [("dashboard", "publish_window_ms")]
    assert upserts == []
    assert "write_time" not in events
    item = next(row for row in result if row.key == "publish_window_ms")
    assert item.value == settings.publish_window_ms
    assert item.is_overridden is False
    assert item.updated_at is None
    assert item.updated_by is None
    assert item.updated_by_name is None
    assert item.previous_value is None


async def test_write_section_rejects_unknown_key_and_out_of_scope_before_db(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未登记键与越界分组在访问数据库前即被拒绝。Args: monkeypatch。"""
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    _stub_crud(monkeypatch, events=events)

    with pytest.raises(RuntimeParamUnknown):
        await param_service.write_section(
            _as_session(session),
            settings=settings,
            section="dashboard",
            payload=RuntimeParamWriteIn(values={"unknown_knob": 1}),
            caller=_caller(),
        )

    with pytest.raises(RuntimeParamUnknown):
        await param_service.write_section(
            _as_session(session),
            settings=settings,
            section="archive",
            payload=RuntimeParamWriteIn(values={"enabled": False}),
            caller=_caller(),
            scope=("dashboard",),
        )

    assert events == []


@pytest.mark.parametrize(
    ("section", "should_lock"),
    [("hvac", True), ("dashboard", False)],
)
async def test_reset_section_runs_zero_selects_and_uses_rowcount(
    monkeypatch: pytest.MonkeyPatch,
    section: str,
    should_lock: bool,
) -> None:
    """验证重置分组零次查询覆盖表，直接消费删除行数并返回默认项。

    Args: monkeypatch, section, should_lock。
    """
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    _stub_crud(monkeypatch, events=events, removed_count=3)
    logged: list[dict[str, Any]] = []

    def capture_info(event: str, _msg: str, **fields: Any) -> None:
        """捕获结构化日志事件与字段。Args: event, _msg, fields。"""
        logged.append({"event": event, **fields})

    monkeypatch.setattr(param_service._logger, "info", capture_info)

    result = await param_service.reset_section(
        _as_session(session),
        settings=settings,
        section=section,
        actor=str(USER_ID),
        scope=(section,),
    )

    expected_events = (
        [f"lock:platform:runtime-params:{section}:{DB_SCHEMA}"]
        if should_lock
        else []
    ) + [f"remove_section:{section}", "flush"]
    assert events == expected_events
    assert logged == [
        {
            "event": "runtime_params_reset",
            "section": section,
            "removed": 3,
            "actor": str(USER_ID),
        }
    ]
    assert result
    assert all(not item.is_overridden for item in result)
    assert all(item.value == item.default_value for item in result)
    assert all(item.updated_at is None for item in result)


async def test_remove_section_crud_returns_exact_and_clamped_rowcount() -> None:
    """验证 remove_section 在真实 SQLite 返回精确删除数并对异常计数钳零。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {DB_SCHEMA: None}},
    )
    async with engine.begin() as connection:
        await connection.run_sync(
            lambda sync_conn: RuntimeParamOverride.__table__.create(
                sync_conn, checkfirst=True
            )
        )
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as session:
        await session.execute(
            insert(RuntimeParamOverride),
            [
                {
                    "section": "dashboard",
                    "key": "publish_window_ms",
                    "value_json": 500,
                    "previous_value_json": 2000,
                    "updated_by": "u1",
                    "updated_at": FIXED_TIME,
                },
                {
                    "section": "dashboard",
                    "key": "publish_max_items",
                    "value_json": 100,
                    "previous_value_json": 200,
                    "updated_by": "u1",
                    "updated_at": FIXED_TIME,
                },
                {
                    "section": "live",
                    "key": "collect_live_max_points",
                    "value_json": 500,
                    "previous_value_json": 1000,
                    "updated_by": "u1",
                    "updated_at": FIXED_TIME,
                },
            ],
        )
        await session.commit()
        assert await override_crud.remove_section(session, "dashboard") == 2
        assert await override_crud.remove_section(session, "dashboard") == 0
        remaining = await override_crud.list_section(session, "live")
        assert [row.key for row in remaining] == ["collect_live_max_points"]
    await engine.dispose()

    assert (
        await override_crud.remove_section(
            _as_session(_RecordingSession([], rowcount=-1)), "dashboard"
        )
        == 0
    )
    assert (
        await override_crud.remove_section(
            _as_session(_RecordingSession([], rowcount=None)), "dashboard"
        )
        == 0
    )


async def test_collect_runtime_params_routes_commit_before_notify(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证采集运行参数写与重置路由先提交事务再发送采集计划变更通知。

    Args: monkeypatch。
    """
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    notifier = _RecordingNotifier(events)
    _stub_crud(monkeypatch, events=events)
    caller = _caller(
        "采集管理员",
        permissions=frozenset({"collect:view", "collect:manage"}),
    )

    app = _build_route_app(settings, session, notifier, caller)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver"
    ) as client:
        written = await client.put(
            f"{API_PREFIX}/collect-runtime-params/archive",
            json={"values": {"enabled": False}},
        )
        assert written.status_code == 200
        body = written.json()
        assert body["message"] == "运行参数已更新"
        archive_item = next(
            item for item in body["data"] if item["key"] == "enabled"
        )
        assert archive_item["value"] is False
        assert archive_item["is_overridden"] is True
        assert archive_item["updated_by_name"] == "采集管理员"
        assert events == [
            "select:archive",
            "write_time",
            "upsert:archive.enabled",
            "flush",
            "commit",
            "notify:runtime_params_changed",
        ]

        events.clear()
        reset = await client.post(
            f"{API_PREFIX}/collect-runtime-params/archive:reset"
        )
        assert reset.status_code == 200
        assert reset.json()["message"] == "运行参数已恢复默认"
        assert events == [
            "remove_section:archive",
            "flush",
            "commit",
            "notify:runtime_params_changed",
        ]


async def test_non_collect_runtime_params_routes_preserve_messages_and_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证大屏、台账与模块路由维持既有提示语、作用域隔离且不触发采集通知。

    Args: monkeypatch。
    """
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    notifier = _RecordingNotifier(events)
    _stub_crud(monkeypatch, events=events)
    caller = _caller(
        "管理员",
        permissions=frozenset(
            {
                "dashboard:view",
                "dashboard:edit",
                "dataset:view",
                "dataset:manage",
                "report:view",
                "report:schedule",
            }
        ),
    )

    app = _build_route_app(settings, session, notifier, caller)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver"
    ) as client:
        listed = await client.get(
            f"{API_PREFIX}/dataset-tables/runtime-params",
            params={"section": "dataset"},
        )
        assert listed.status_code == 200
        assert all(row["section"] == "dataset" for row in listed.json()["data"])

        invalid_read = await client.get(
            f"{API_PREFIX}/dataset-tables/runtime-params",
            params={"section": "archive"},
        )
        assert invalid_read.status_code == 400
        assert invalid_read.json()["code"] == 41020

        updated_dataset = await client.put(
            f"{API_PREFIX}/dataset-tables/runtime-params/dataset",
            json={"values": {"dataset_enabled": True}},
        )
        assert updated_dataset.status_code == 200
        assert updated_dataset.json()["message"] == "运行参数已更新"

        reset_dataset = await client.post(
            f"{API_PREFIX}/dataset-tables/runtime-params/dataset:reset"
        )
        assert reset_dataset.status_code == 200
        assert reset_dataset.json()["message"] == "运行参数已恢复默认"

        updated_report = await client.put(
            f"{API_PREFIX}/report-schedules/runtime-params/report",
            json={"values": {"report_schedule_enabled": True}},
        )
        assert updated_report.status_code == 200
        assert updated_report.json()["message"] == "ok"

        out_of_scope = await client.put(
            f"{API_PREFIX}/runtime-params/archive",
            json={"values": {"enabled": False}},
        )
        assert out_of_scope.status_code == 400
        assert out_of_scope.json()["code"] == 41020

    assert "commit" not in events
    assert not any(event.startswith("notify:") for event in events)


async def test_read_items_with_section_looks_up_specs_only_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证指定分组读取运行参数时仅查找一次参数规格目录。

    Args: monkeypatch。
    """
    settings = build_settings()
    events: list[str] = []
    session = _RecordingSession(events)
    _stub_crud(monkeypatch, events=events)
    spec_lookups: list[str] = []
    real_require_specs = param_service.require_specs

    def spy_require_specs(section: str) -> Any:
        """记录分组规格查找次数并转交真实实现。Args: section。"""
        spec_lookups.append(section)
        return real_require_specs(section)

    monkeypatch.setattr(param_service, "require_specs", spy_require_specs)
    items = await param_service.read_items(
        _as_session(session),
        settings=settings,
        section="archive",
        scope=("collect", "archive"),
    )
    assert items
    assert all(item.section == "archive" for item in items)
    assert spec_lookups == ["archive"]

    spec_lookups.clear()
    all_items = await param_service.read_items(
        _as_session(session),
        settings=settings,
        section=None,
        scope=("collect", "archive"),
    )
    assert {item.section for item in all_items} == {"collect", "archive"}
    assert spec_lookups == ["collect", "archive"]

    specs = param_service.require_in_scope("archive", ("collect", "archive"))
    assert specs
    with pytest.raises(RuntimeParamUnknown):
        param_service.require_in_scope("dashboard", ("collect", "archive"))


async def test_override_write_time_normalizes_naive_and_offset_datetimes() -> (
    None
):
    """验证 write_time 对无时区与非 UTC 偏移时间戳均归一为 UTC 带时区时刻。"""

    class _ScalarSession:
        """返回预设标量时间的轻量异步会话替身。"""

        def __init__(self, value: datetime) -> None:
            """初始化预设返回时间。Args: value。"""
            self.value = value

        async def execute(self, _statement: Any) -> Any:
            """返回包含预设标量时间的执行结果。Args: _statement。"""
            return SimpleNamespace(scalar_one=lambda: self.value)

    naive = FIXED_TIME.replace(tzinfo=None)
    assert naive.tzinfo is None
    naive_out = await override_crud.write_time(
        cast("AsyncSession", _ScalarSession(naive))
    )
    assert naive_out.tzinfo == UTC
    assert naive_out == FIXED_TIME

    shanghai = timezone(timedelta(hours=8))
    offset_dt = datetime(2026, 8, 15, 14, 30, 0, tzinfo=shanghai)
    offset_out = await override_crud.write_time(
        cast("AsyncSession", _ScalarSession(offset_dt))
    )
    assert offset_out.tzinfo == UTC
    assert offset_out == datetime(2026, 8, 15, 6, 30, 0, tzinfo=UTC)

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        maker = async_sessionmaker(engine, expire_on_commit=False)
        async with maker() as session:
            sqlite_out = await override_crud.write_time(session)
            assert sqlite_out.tzinfo == UTC
    finally:
        await engine.dispose()
