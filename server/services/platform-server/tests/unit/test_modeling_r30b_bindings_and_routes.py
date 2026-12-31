"""验证 R30b 建模公式注册单趟写入、绑定合并刷新与轻量路由依赖契约。"""

import inspect
import uuid
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import httpx
import pytest
from contract.test_route_matrix import gate_two_requirement, iter_routes
from fastapi import FastAPI, Request
from fastapi.routing import APIRoute
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.errors.handlers import register_exception_handlers
from lib.idempotency import IdempotencyStore
from lib.objectstore import ObjectStore
from lib.testing import InMemoryCache
from platform_server.apps.dataset.formula import (
    EMPTY_LIBRARY,
    PARAM_COLUMN,
    PARAM_VALUE,
    FxEntry,
    FxParam,
)
from platform_server.apps.dataset.models import DatasetFormula
from platform_server.apps.dataset.schemas import (
    FormulaDefOut,
    FormulaParamSpec,
    FormulaUsageOut,
)
from platform_server.apps.dataset.services import (
    formula_library,
    formula_usage,
    library_service,
)
from platform_server.apps.modeling import catalog, configuration_deps, schemas
from platform_server.apps.modeling import deps as modeling_deps
from platform_server.apps.modeling.api import (
    modeling_deployments,
    modeling_models,
)
from platform_server.apps.modeling.errors import (
    BindingCodeTaken,
    BindingEntryChanged,
    BindingParamsMismatch,
    ModelVersionUnservable,
)
from platform_server.apps.modeling.management_errors import ModelingArchived
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelingModelVersion,
)
from platform_server.apps.modeling.models.template import (
    ModelingConfigurationAudit,
)
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.services import (
    Actor,
    binding_service,
    deployment_service,
    formula_registration,
    model_service,
)
from platform_server.apps.modeling.services.binding_service import BindingDraft
from platform_server.container import Container
from platform_server.deps import (
    get_caller,
    get_container,
    get_idempotency_key,
    get_object_store,
    get_session,
)
from unit.test_modeling_code_conflicts import (
    BINDING_FOREIGN_KEY,
    BINDING_UNIQUE,
    integrity_error,
)

NOW = datetime(2026, 12, 29, 10, 0, tzinfo=UTC)  # 固定测试时间
PREFIX = "/api/v1/platform"  # 平台接口前缀
ACCOUNT_ID = uuid.UUID("0198f400-0000-7000-8000-000000000101")  # 测试账号标识
PIPELINE_ID = uuid.UUID("0198f400-0000-7000-8000-000000000102")  # 测试流程标识
VERSION_A_ID = uuid.UUID("0198f400-0000-7000-8000-000000000103")  # 版本一标识
VERSION_B_ID = uuid.UUID("0198f400-0000-7000-8000-000000000104")  # 版本二标识
BINDING_ID = uuid.UUID("0198f400-0000-7000-8000-000000000105")  # 测试绑定标识
DEPLOYMENT_ID = uuid.UUID("0198f400-0000-7000-8000-000000000106")  # 部署标识
ACTOR = Actor(str(ACCOUNT_ID), "tester", "198.51.100.7")  # 带来源地址的操作者
FULL_CALLER = CallerContext(  # 持有建模与公式管理权限的调用者
    user_id=ACCOUNT_ID,
    username="tester",
    role="admin",
    permissions=frozenset(
        {
            catalog.MODELING_VIEW,
            catalog.MODELING_MANAGE,
            catalog.MODELING_PUBLISH,
            catalog.DATASET_MANAGE,
        }
    ),
)
DEFAULT_INPUTS = [  # 默认模型入口列签名
    {"key": "temp", "label": "温度"},
    {"key": "load", "label": "负荷"},
]


class _SpySession:
    """记录添加对象与刷新次数并可注入约束错误的异步会话替身。"""

    def __init__(self, *, flush_error: Exception | None = None) -> None:
        """初始化记录列表与可选刷新异常。Args: flush_error。"""
        self.added: list[object] = []
        self.flush_count = 0
        self.flush_error = flush_error

    def add(self, row: object) -> None:
        """登记待写入对象并补齐缺失主键。Args: row。"""
        if isinstance(row, ModelingBinding) and row.id is None:
            row.id = uuid.uuid4()
        self.added.append(row)

    async def flush(self) -> None:
        """累计刷新次数并在配置异常时抛出。"""
        self.flush_count += 1
        if self.flush_error is not None:
            raise self.flush_error


def _as_session(spy: _SpySession | None = None) -> AsyncSession:
    """将会话替身转为异步会话类型。Args: spy。"""
    return cast("AsyncSession", spy or _SpySession())


def _audits_in(spy: _SpySession) -> list[ModelingConfigurationAudit]:
    """提取会话替身中记录的全部配置审计对象。Args: spy。"""
    return [x for x in spy.added if isinstance(x, ModelingConfigurationAudit)]


def _version(
    version_id: uuid.UUID = VERSION_A_ID,
    *,
    task: str = "regression",
    is_servable: bool = True,
    unservable_reason: str | None = None,
    inputs: list[dict[str, str]] | None = None,
    feature_keys: list[str] | None = None,
) -> ModelingModelVersion:
    """构造模型版本测试对象。

    Args: version_id, task, is_servable, unservable_reason, inputs,
        feature_keys。
    """
    sig = {"inputs": DEFAULT_INPUTS if inputs is None else inputs}
    return ModelingModelVersion(
        id=version_id,
        pipeline_id=PIPELINE_ID,
        version=2,
        name="能耗模型",
        algo="linear_regression",
        task=task,
        servable=is_servable,
        serving_channel="json",
        unservable_reason=unservable_reason,
        serving_json={},
        signature_json=sig,
        feature_keys=feature_keys or ["temp", "load"],
        target_key="energy",
        metrics_json={},
        fingerprint_json={},
        created_by=ACTOR.user_id,
        created_by_name=ACTOR.name,
        created_at=NOW,
    )


def _formula_out(code: str, params: list[str]) -> FormulaDefOut:
    """构造新建公式出参。Args: code, params。"""
    return FormulaDefOut(
        id=uuid.uuid4(),
        code=code,
        name="能耗模型",
        category="custom",
        expression=formula_registration.expression_of(code, params),
        params=[FormulaParamSpec(name=n, kind=PARAM_COLUMN) for n in params],
        description="由模型「能耗模型」第 2 版计算",
        is_builtin=False,
        is_enabled=True,
        signature=f"@{code}({', '.join(params)})",
        created_at=NOW,
        updated_at=NOW,
    )


def _fx_entry(code: str, *params: tuple[str, str]) -> FxEntry:
    """构造公式条目值对象。Args: code, params。"""
    slots = ", ".join(f"{{{n}}}" for n, _ in params)
    return FxEntry(
        code=code,
        name=code,
        expression=f"PREDICT('{code}', {slots})",
        params=tuple(FxParam(name=n, kind=k) for n, k in params),
    )


def _binding_row() -> ModelingBinding:
    """构造模型公式绑定记录。"""
    param_map = [
        {"param": "温度", "feature": "temp"},
        {"param": "负荷", "feature": "load"},
    ]
    return ModelingBinding(
        id=BINDING_ID,
        fx_code="FX_ENERGY",
        model_version_id=VERSION_A_ID,
        param_map_json=param_map,
        param_names_snapshot=["温度", "负荷"],
        is_enabled=True,
        created_by=ACTOR.user_id,
        created_by_name=ACTOR.name,
        created_at=NOW,
        updated_at=NOW,
    )


def _binding_out(fx_code: str) -> schemas.ModelBindingOut:
    """构造绑定出参样例。Args: fx_code。"""
    return schemas.ModelBindingOut(
        id=BINDING_ID,
        fx_code=fx_code,
        model_version_id=VERSION_A_ID,
        param_map=[],
        is_enabled=True,
        is_orphaned=False,
        created_by_name=FULL_CALLER.username,
        created_at=NOW,
        updated_at=NOW,
    )


def _fake_request(client_host: str | None) -> Request:
    """构造带可选客户端地址的请求。Args: client_host。"""
    scope: dict[str, Any] = {
        "type": "http",
        "method": "POST",
        "path": f"{PREFIX}/modeling-bindings",
        "headers": [],
        "client": (client_host, 9000) if client_host is not None else None,
        "app": FastAPI(),
    }
    return Request(scope)


def _dependency_calls(route: APIRoute) -> list[object]:
    """收集路由依赖树中的全部可调用依赖。Args: route。"""
    calls: list[object] = []
    pending = list(route.dependant.dependencies)
    while pending:
        dep = pending.pop()
        calls.append(dep.call)
        pending.extend(dep.dependencies)
    return calls


def _route_for(app: FastAPI, path: str, method: str) -> APIRoute:
    """按路径与方法定位路由定义。Args: app, path, method。"""
    return next(
        route
        for route in iter_routes(app)
        if route.path == path and method in (route.methods or set())
    )


def _capture_actor[T](
    captured: list[Actor], value: T
) -> Callable[..., Coroutine[Any, Any, T]]:
    """构造记录操作者并返回固定结果的异步桩。Args: captured, value。"""

    async def _stub(*args: Any, **kwargs: Any) -> T:
        """记录操作者并返回预设值。Args: args, kwargs。"""
        actor = kwargs["actor"] if "actor" in kwargs else args[-1]
        captured.append(cast("Actor", actor))
        return value

    return _stub


def _mounted_app() -> FastAPI:
    """挂载建模版本、绑定与部署路由并注入依赖替身。"""
    spy = _SpySession()
    settings = SimpleNamespace(
        modeling_trusted_operator_accounts=frozenset(),
        modeling_stream="modeling:runs",
        modeling_group="modeling-workers",
        app_instance="platform-test",
    )
    container = cast(
        "Container",
        SimpleNamespace(
            idempotency=IdempotencyStore(InMemoryCache(), "modeling-r30b"),
            database=spy,
            settings=settings,
            object_store=cast("ObjectStore", SimpleNamespace()),
            model_inference=SimpleNamespace(),
        ),
    )
    app = FastAPI()
    register_exception_handlers(app)
    for router in (
        modeling_models.versions,
        modeling_models.bindings,
        modeling_deployments.deployments,
    ):
        app.include_router(router)
    app.state.container = container
    app.dependency_overrides.update(
        {
            get_container: lambda: container,
            get_session: lambda: _as_session(spy),
            get_caller: lambda: FULL_CALLER,
            get_object_store: lambda: container.object_store,
        }
    )
    return app


async def test_register_formula_rejects_archived_and_unservable_before_insert(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证一键注册提前拦截归档与不可服务版本。Args: monkeypatch。"""
    create_formula = AsyncMock()
    patch = monkeypatch.setattr
    patch(library_service, "create_formula", create_formula)
    patch(
        formula_registration,
        "require_active_version",
        AsyncMock(side_effect=ModelingArchived("模型版本已归档")),
    )
    with pytest.raises(ModelingArchived):
        await formula_registration.register_formula(
            _as_session(), version_id=VERSION_A_ID, fx_code="FX_A", actor=ACTOR
        )
    for bad in (
        _version(task="rule_calculation"),
        _version(is_servable=False, unservable_reason="缺少训练产物"),
        _version(is_servable=False, unservable_reason=None),
    ):
        patch(
            formula_registration,
            "require_active_version",
            AsyncMock(return_value=bad),
        )
        with pytest.raises(ModelVersionUnservable):
            await formula_registration.register_formula(
                _as_session(),
                version_id=VERSION_A_ID,
                fx_code="FX_B",
                actor=ACTOR,
            )
    create_formula.assert_not_awaited()


async def test_register_formula_inserts_binding_single_pass_without_reload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证一键注册单趟解析并直调落库绑定，不重载公式库。Args: monkeypatch。"""
    version = _version()
    assert formula_registration.param_names_of(version) == ["温度", "负荷"]
    events: list[str] = []

    async def fake_active(
        _session: AsyncSession, _version_id: uuid.UUID
    ) -> ModelingModelVersion:
        """记录归档校验并返回版本。Args: _session, _version_id。"""
        events.append("require_active_version")
        return version

    async def fake_formula(
        _session: AsyncSession, *, payload: Any
    ) -> FormulaDefOut:
        """记录公式创建并返回出参。Args: _session, payload。"""
        events.append("create_formula")
        return _formula_out(payload.code, [p.name for p in payload.params])

    real_insert = binding_service.insert_binding

    async def spy_insert(*args: Any, **kwargs: Any) -> ModelingBinding:
        """记录绑定落库并委托真实逻辑。Args: args, kwargs。"""
        events.append("insert_binding")
        return await real_insert(*args, **kwargs)

    forbid = AsyncMock(side_effect=AssertionError("不得触发冗余加载或创建"))
    patch = monkeypatch.setattr
    patch(formula_registration, "require_active_version", fake_active)
    patch(library_service, "create_formula", fake_formula)
    patch(binding_service, "insert_binding", spy_insert)
    for mod, name in (
        (binding_service, "create_binding"),
        (formula_library, "load_library"),
        (formula_library, "load_entry"),
    ):
        patch(mod, name, forbid)

    spy = _SpySession()
    result = await formula_registration.register_formula(
        _as_session(spy), version_id=VERSION_A_ID, fx_code="FX_1", actor=ACTOR
    )
    assert events == [
        "require_active_version",
        "create_formula",
        "insert_binding",
    ]
    assert (spy.flush_count, result.formula.code, result.binding.fx_code) == (
        1,
        "FX_1",
        "FX_1",
    )
    assert result.binding.param_names_snapshot == ["温度", "负荷"]
    assert result.binding.param_map_json == [
        {"param": "温度", "feature": "temp"},
        {"param": "负荷", "feature": "load"},
    ]
    assert [(a.action, a.source_ip) for a in _audits_in(spy)] == [
        ("binding_created", ACTOR.source_ip)
    ]
    forbid.assert_not_awaited()


async def test_register_formula_handles_orphan_binding_integrity_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证孤儿绑定冲突映射为业务冲突，其他约束原样上抛。Args: monkeypatch。"""
    patch = monkeypatch.setattr
    patch(
        formula_registration,
        "require_active_version",
        AsyncMock(return_value=_version()),
    )
    patch(
        library_service,
        "create_formula",
        AsyncMock(return_value=_formula_out("FX_O", ["温度", "负荷"])),
    )
    for constraint, expected_exc in (
        (BINDING_UNIQUE, BindingCodeTaken),
        (BINDING_FOREIGN_KEY, IntegrityError),
    ):
        raced = _SpySession(flush_error=integrity_error(constraint))
        with pytest.raises(expected_exc):
            await formula_registration.register_formula(
                _as_session(raced),
                version_id=VERSION_A_ID,
                fx_code="FX_O",
                actor=ACTOR,
            )
        assert _audits_in(raced) == []


async def test_load_entry_queries_single_row_and_supports_builtin_and_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 load_entry 单行查询公式条目且不扫描全表。Args: monkeypatch。"""
    forbid_all = AsyncMock(side_effect=AssertionError("不得扫描全部公式"))
    rows = [
        DatasetFormula(
            id=uuid.uuid4(),
            code=code,
            name=name,
            category=cat,
            expression=expr,
            params_json=[{"name": pname, "kind": PARAM_COLUMN}],
            description=desc,
            is_builtin=builtin,
            is_enabled=enabled,
        )
        for code, name, cat, expr, pname, desc, builtin, enabled in (
            (
                "FX_CUSTOM",
                "自定义公式",
                "custom",
                "PREDICT('FX_CUSTOM', {x})",
                "x",
                "自定义说明",
                False,
                True,
            ),
            (
                "PCT_DIFF",
                "环比变化率",
                "ratio",
                "({curr} - {base}) / {base}",
                "curr",
                None,
                True,
                False,
            ),
        )
    ]
    get_by_code = AsyncMock(side_effect=[*rows, None])
    patch = monkeypatch.setattr
    patch(formula_library.formula_crud, "list_all", forbid_all)
    patch(formula_library.formula_crud, "get_by_code", get_by_code)

    session = _as_session()
    custom = await formula_library.load_entry(session, "FX_CUSTOM")
    builtin = await formula_library.load_entry(session, "PCT_DIFF")
    missing = await formula_library.load_entry(session, "NO_SUCH_FX")
    assert custom == FxEntry(
        code="FX_CUSTOM",
        name="自定义公式",
        expression="PREDICT('FX_CUSTOM', {x})",
        params=(FxParam(name="x", kind=PARAM_COLUMN),),
        category="custom",
        description="自定义说明",
        is_enabled=True,
    )
    assert builtin is not None
    assert (builtin.code, builtin.is_enabled, missing) == (
        "PCT_DIFF",
        False,
        None,
    )
    forbid_all.assert_not_awaited()
    assert get_by_code.await_count == 3


async def test_create_binding_fast_fails_and_uses_load_entry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证手动创建绑定保留编码预检并改用单条公式查询。Args: monkeypatch。"""
    forbid_load = AsyncMock(side_effect=AssertionError("不得调用 load_library"))
    require_active = AsyncMock(return_value=_version())
    patch = monkeypatch.setattr
    crud = binding_service.binding_crud
    patch(formula_library, "load_library", forbid_load)
    patch(binding_service, "require_active_version", require_active)
    patch(crud, "get_by_code", AsyncMock(return_value=_binding_row()))
    draft = BindingDraft(fx_code="FX_OK", model_version_id=VERSION_A_ID)
    with pytest.raises(BindingCodeTaken):
        await binding_service.create_binding(
            _as_session(), draft=draft, actor=ACTOR
        )
    require_active.assert_not_awaited()

    patch(crud, "get_by_code", AsyncMock(return_value=None))
    ok_entry = _fx_entry(
        "FX_OK", ("温度", PARAM_COLUMN), ("负荷", PARAM_COLUMN)
    )
    load_entry = AsyncMock(return_value=ok_entry)
    patch(formula_library, "load_entry", load_entry)
    spy = _SpySession()
    created = await binding_service.create_binding(
        _as_session(spy), draft=draft, actor=ACTOR
    )
    assert (created.fx_code, created.param_names_snapshot, spy.flush_count) == (
        "FX_OK",
        ["温度", "负荷"],
        1,
    )
    load_entry.assert_awaited_once()
    forbid_load.assert_not_awaited()

    bad_val = _fx_entry("FX_V", ("温度", PARAM_COLUMN), ("系数", PARAM_VALUE))
    for bad_entry, message in (
        (None, "没有这条条目"),
        (bad_val, "非列形参"),
        (_fx_entry("FX_S", ("温度", PARAM_COLUMN)), "对不上"),
    ):
        patch(formula_library, "load_entry", AsyncMock(return_value=bad_entry))
        with pytest.raises(BindingParamsMismatch, match=message):
            await binding_service.create_binding(
                _as_session(), draft=draft, actor=ACTOR
            )


async def test_update_binding_coalesces_lookup_and_single_flush_when_both_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证同时换版与启停单次加载与刷新并写双审计。Args: monkeypatch。"""
    get_binding = AsyncMock(return_value=_binding_row())
    usage = FormulaUsageOut(
        table_id=uuid.uuid4(),
        table_code="energy_ledger",
        table_name="能耗台账",
        column_id=uuid.uuid4(),
        column_key="pred_energy",
        column_name="预测能耗",
        formula="@FX_ENERGY({temp}, {load})",
        is_direct=True,
    )
    patch = monkeypatch.setattr
    patch(binding_service.binding_crud, "get", get_binding)
    patch(
        binding_service,
        "require_active_version",
        AsyncMock(return_value=_version(VERSION_B_ID)),
    )
    no_lib = AsyncMock(return_value=EMPTY_LIBRARY)
    patch(formula_library, "load_library", no_lib)
    patch(formula_usage, "find_usages", AsyncMock(return_value=[usage]))

    spy = _SpySession()
    payload = schemas.ModelBindingUpdateIn(
        model_version_id=VERSION_B_ID, is_enabled=False
    )
    impact = await model_service.update_binding(
        _as_session(spy), binding_id=BINDING_ID, payload=payload, actor=ACTOR
    )
    assert (get_binding.await_count, spy.flush_count) == (1, 1)
    assert (impact.model_version_id, impact.is_enabled) == (VERSION_B_ID, False)
    assert [(u.table_code, u.column_key) for u in impact.usages] == [
        ("energy_ledger", "pred_energy")
    ]
    audits = _audits_in(spy)
    assert [(a.action, a.before_json, a.after_json) for a in audits] == [
        (
            "binding_rebound",
            {"model_version_id": str(VERSION_A_ID)},
            {"model_version_id": str(VERSION_B_ID)},
        ),
        ("binding_toggled", {"is_enabled": True}, {"is_enabled": False}),
    ]
    assert {a.source_ip for a in audits} == {ACTOR.source_ip}


async def test_update_binding_single_field_remap_and_noop_paths(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单字段换版、启停、空操作与换形确认分支。Args: monkeypatch。"""
    patch = monkeypatch.setattr
    crud = binding_service.binding_crud
    update_in = schemas.ModelBindingUpdateIn
    empty_lib = AsyncMock(return_value=EMPTY_LIBRARY)
    patch(formula_library, "load_library", empty_lib)
    patch(formula_usage, "find_usages", AsyncMock(return_value=[]))
    reordered = _version(
        VERSION_B_ID,
        inputs=list(reversed(DEFAULT_INPUTS)),
        feature_keys=["load", "temp"],
    )
    patch(crud, "get", AsyncMock(return_value=_binding_row()))
    patch(
        binding_service,
        "require_active_version",
        AsyncMock(return_value=reordered),
    )
    spy_reject = _SpySession()
    with pytest.raises(BindingEntryChanged):
        await model_service.update_binding(
            _as_session(spy_reject),
            binding_id=BINDING_ID,
            payload=update_in(model_version_id=VERSION_B_ID),
            actor=ACTOR,
        )
    assert spy_reject.flush_count == 0

    cases = (
        (
            update_in(model_version_id=VERSION_B_ID, is_remap_confirmed=True),
            1,
            ["binding_rebound"],
        ),
        (update_in(is_enabled=False), 1, ["binding_toggled"]),
        (update_in(), 0, []),
    )
    for payload, expected_flush, expected_actions in cases:
        patch(crud, "get", AsyncMock(return_value=_binding_row()))
        spy = _SpySession()
        updated = await model_service.update_binding(
            _as_session(spy),
            binding_id=BINDING_ID,
            payload=payload,
            actor=ACTOR,
        )
        assert (spy.flush_count, updated.id) == (expected_flush, BINDING_ID)
        assert [a.action for a in _audits_in(spy)] == expected_actions


def test_get_publish_actor_and_template_write_guardrails() -> None:
    """验证轻量发布身份提取来源地址且保留模板写上下文。"""
    for host in ("203.0.113.55", None):
        assert configuration_deps.get_publish_actor(
            _fake_request(host), FULL_CALLER
        ) == Actor(str(ACCOUNT_ID), FULL_CALLER.username, host)
    assert hasattr(configuration_deps, "ConfigurationWriteContext")
    assert hasattr(configuration_deps, "get_template_write")


async def test_binding_routes_use_lightweight_publish_actor_and_keep_source_ip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证绑定写路由使用轻量发布身份且保留来源地址。Args: monkeypatch。"""
    app = _mounted_app()
    schema = app.openapi()
    bind_tpl = f"{PREFIX}/modeling-bindings/{{binding_id}}"
    for path, method in (
        (f"{PREFIX}/modeling-bindings", "POST"),
        (bind_tpl, "PATCH"),
        (bind_tpl, "DELETE"),
    ):
        route = _route_for(app, path, method)
        calls = _dependency_calls(route)
        assert configuration_deps.get_publish_actor in calls
        assert modeling_deps.get_session in calls
        assert modeling_deps.get_publish_context not in calls
        assert get_idempotency_key not in calls
        assert gate_two_requirement(route) == (
            frozenset({catalog.MODELING_PUBLISH}),
            "all",
        )
        params = schema["paths"][path][method.lower()].get("parameters", [])
        assert "idempotency-key" not in {
            p["name"].lower() for p in params if p.get("in") == "header"
        }

    out = _binding_out("FX_ROUTE")
    impact = schemas.ModelBindingImpactOut(**out.model_dump(), usages=[])
    captured: list[Actor] = []
    patch = monkeypatch.setattr
    patch(
        binding_service,
        "create_binding",
        _capture_actor(captured, _binding_row()),
    )
    patch(model_service, "update_binding", _capture_actor(captured, impact))
    patch(modeling_models, "delete_binding", _capture_actor(captured, None))

    body = {"fx_code": "FX_ROUTE", "model_version_id": str(VERSION_A_ID)}
    bind_url = f"{PREFIX}/modeling-bindings/{BINDING_ID}"
    reqs: tuple[tuple[str, str, dict[str, Any] | None], ...] = (
        ("POST", f"{PREFIX}/modeling-bindings", body),
        ("PATCH", bind_url, {"is_enabled": False}),
        ("DELETE", bind_url, None),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("203.0.113.55", 8080)),
        base_url="http://testserver",
    ) as client:
        statuses = [
            (await client.request(m, url, json=payload)).status_code
            for m, url, payload in reqs
        ]
    assert statuses == [201, 200, 204]
    expected = Actor(str(ACCOUNT_ID), FULL_CALLER.username, "203.0.113.55")
    assert captured == [expected, expected, expected]


async def test_cleaned_routes_keep_decorator_status_codes_without_response_arg(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证清理冗余状态码后的四条路由保留状态码契约。Args: monkeypatch。"""
    app = _mounted_app()
    ver_tpl = f"{PREFIX}/modeling-model-versions/{{version_id}}"
    dep_tpl = f"{PREFIX}/modeling-deployments/{{deployment_id}}"
    for path, method, code in (
        (f"{ver_tpl}:register-formula", "POST", 201),
        (ver_tpl, "DELETE", 204),
        (f"{PREFIX}/modeling-bindings", "POST", 201),
        (dep_tpl, "DELETE", 204),
    ):
        route = _route_for(app, path, method)
        assert route.status_code == code
        assert "response" not in inspect.signature(route.endpoint).parameters

    binding = _binding_row()
    formula_res = formula_registration.RegisteredFormula(
        formula=_formula_out("FX_CLEAN", ["温度", "负荷"]), binding=binding
    )
    ver_cmd = CommandResourceOut(id=VERSION_A_ID)
    dep_cmd = CommandResourceOut(id=DEPLOYMENT_ID)
    for target, name, value in (
        (formula_registration, "register_formula", formula_res),
        (model_service, "retire_version_command", ver_cmd),
        (binding_service, "create_binding", binding),
        (deployment_service, "delete_deployment_command", dep_cmd),
    ):
        monkeypatch.setattr(target, name, AsyncMock(return_value=value))
    ver_url = f"{PREFIX}/modeling-model-versions/{VERSION_A_ID}"
    bind_body = {"fx_code": "FX_CLEAN", "model_version_id": str(VERSION_A_ID)}
    reqs: tuple[tuple[str, str, dict[str, Any] | None], ...] = (
        ("POST", f"{ver_url}:register-formula", {"fx_code": "FX_CLEAN"}),
        ("DELETE", ver_url, None),
        ("POST", f"{PREFIX}/modeling-bindings", bind_body),
        ("DELETE", f"{PREFIX}/modeling-deployments/{DEPLOYMENT_ID}", None),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        statuses = [
            (await client.request(m, url, json=payload)).status_code
            for m, url, payload in reqs
        ]
    assert statuses == [201, 204, 201, 204]
