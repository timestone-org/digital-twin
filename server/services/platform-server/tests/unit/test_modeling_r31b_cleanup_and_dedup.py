"""验证 R31b 建模退役锁序、单趟图解析、发布依赖复用与死代码清理契约。"""

import importlib
import sys
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import httpx
import numpy
import pytest
import sklearn
from contract.test_route_matrix import gate_two_requirement, iter_routes
from fastapi import APIRouter, FastAPI
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import run_after_commit_hooks
from lib.errors import PermissionDenied
from lib.errors.handlers import register_exception_handlers
from lib.idempotency import IdempotencyStore
from lib.objectstore import ObjectStore, ObjectStoreError
from lib.testing import InMemoryCache
from platform_server import deps as app_deps
from platform_server.apps.dataset.formula import PARAM_COLUMN
from platform_server.apps.dataset.schemas import (
    FormulaDefOut,
    FormulaParamSpec,
)
from platform_server.apps.modeling import (
    catalog,
    errors,
    management_errors,
    models,
    schemas,
)
from platform_server.apps.modeling import deps as modeling_deps
from platform_server.apps.modeling.api import modeling_models, modeling_runs
from platform_server.apps.modeling.crud import model_version_crud
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services import (
    Actor,
    artifact_store,
    binding_service,
    constraints,
    formula_registration,
    frame_export,
    model_provider,
    model_service,
    operator_results,
    presenters,
    run_deletion,
    run_service,
    workflow_publication,
)
from platform_server.container import Container

NOW = datetime(2026, 12, 29, 8, 0, tzinfo=UTC)  # 固定测试时间戳
PREFIX = "/api/v1/platform"  # 平台接口前缀
ACCOUNT_ID = uuid.UUID("0198f500-0000-7000-8000-000000000001")  # 测试账号 ID
PIPELINE_ID = uuid.UUID("0198f500-0000-7000-8000-000000000002")  # 工作流 ID
RUN_ID = uuid.UUID("0198f500-0000-7000-8000-000000000003")  # 运行 ID
VERSION_ID = uuid.UUID("0198f500-0000-7000-8000-000000000004")  # 版本 ID
BINDING_ID = uuid.UUID("0198f500-0000-7000-8000-000000000005")  # 绑定 ID
DEPLOY_ID = uuid.UUID("0198f500-0000-7000-8000-000000000006")  # 部署 ID
FULL_CALLER = CallerContext(  # 具备完整建模与公式权限的测试调用者
    user_id=ACCOUNT_ID,
    username="r31b-tester",
    role="admin",
    permissions=frozenset(
        (
            catalog.MODELING_VIEW,
            catalog.MODELING_MANAGE,
            catalog.MODELING_RUN,
            catalog.MODELING_PUBLISH,
            catalog.DATASET_MANAGE,
        )
    ),
)


class _SpySession:
    """记录会话查询、刷新、删除与提交后钩子的异步会话替身。"""

    def __init__(self, *, flush_error: Exception | None = None) -> None:
        """初始化记录容器与可选刷新异常。Args: flush_error。"""
        self.info: dict[str, Any] = {}
        self.calls: list[tuple[str, Any]] = []
        self.flush_error = flush_error
        self.get_results: dict[tuple[type[Any], uuid.UUID], object] = {}

    async def get(
        self, entity: type[Any], ident: uuid.UUID, **kwargs: Any
    ) -> Any:
        """记录精确表查询并返回预设记录。Args: entity, ident, kwargs。"""
        self.calls.append(
            (
                "get",
                (
                    entity,
                    ident,
                    bool(kwargs.get("with_for_update", False)),
                    bool(kwargs.get("populate_existing", False)),
                ),
            )
        )
        return self.get_results.get((entity, ident))

    async def refresh(self, instance: object, **kwargs: Any) -> None:
        """记录带锁刷新调用。Args: instance, kwargs。"""
        self.calls.append(
            ("refresh", (instance, bool(kwargs.get("with_for_update", False))))
        )

    async def delete(self, instance: object) -> None:
        """记录删除的对象。Args: instance。"""
        self.calls.append(("delete", instance))

    async def flush(self) -> None:
        """记录刷新次数并在配置异常时抛出。"""
        self.calls.append(("flush", None))
        if self.flush_error is not None:
            raise self.flush_error

    @property
    def as_session(self) -> AsyncSession:
        """返回适配为异步会话类型的自身引用。"""
        return cast("AsyncSession", self)

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """返回自身作为短事务会话。"""
        yield self.as_session


@dataclass
class _SelectiveFailingStore:
    """支持按前缀注入失败的对象存储替身。"""

    fail_prefix: str | None = None
    attempted: list[str] = field(default_factory=list[str])
    deleted: list[str] = field(default_factory=list[str])

    async def delete_prefix(self, prefix: str) -> None:
        """记录删除请求并在命中故障前缀时抛错。Args: prefix。"""
        self.attempted.append(prefix)
        if self.fail_prefix is not None and prefix == self.fail_prefix:
            raise ObjectStoreError("模拟对象存储删除失败")
        self.deleted.append(prefix)


class _FkError(Exception):
    """携带外键约束名的驱动异常替身。"""

    constraint_name: str

    def __init__(self, constraint_name: str) -> None:
        """初始化异常约束名。Args: constraint_name。"""
        super().__init__(constraint_name)
        self.constraint_name = constraint_name


def _fk_error(constraint: str) -> IntegrityError:
    """构造带指定外键约束名的完整性错误。Args: constraint。"""
    return IntegrityError("DELETE", {}, _FkError(constraint))


def _audit_fields() -> dict[str, Any]:
    """返回测试模型记录共用的创建者与时间字段。"""
    return {
        "created_by": str(ACCOUNT_ID),
        "created_by_name": FULL_CALLER.username,
        "created_at": NOW,
    }


def _model_version(*, is_rule: bool = False) -> Any:
    """构造训练模型或规则版本记录。Args: is_rule。"""
    cls = models.ModelingRuleVersion if is_rule else models.ModelingModelVersion
    jsons = dict.fromkeys(
        ("serving_json", "signature_json", "metrics_json", "fingerprint_json")
    )
    return cls(
        id=VERSION_ID,
        pipeline_id=PIPELINE_ID,
        run_id=RUN_ID,
        version=1,
        name="能耗模型",
        algo="energy_rules" if is_rule else "linear_regression",
        task="rule_calculation" if is_rule else "regression",
        servable=True,
        serving_channel="json",
        feature_keys=["x"],
        target_key=None if is_rule else "y",
        **_audit_fields(),
        **{name: {} for name in jsons},
    )


def _run_row(
    *,
    status: str = "succeeded",
    publication_status: str = "published",
    graph_snapshot: dict[str, Any] | None = None,
) -> models.ModelingRun:
    """构造运行记录对象。Args: status, publication_status, graph_snapshot。"""
    return models.ModelingRun(
        id=RUN_ID,
        pipeline_id=PIPELINE_ID,
        status=status,
        trigger="manual",
        row_count=12,
        source_truncated=False,
        is_keeping_frames=False,
        publication_status=publication_status,
        graph_snapshot=graph_snapshot or {"nodes": [], "edges": []},
        **_audit_fields(),
    )


def _binding_row() -> models.ModelingBinding:
    """构造公式绑定记录对象。"""
    return models.ModelingBinding(
        id=BINDING_ID,
        fx_code="FX_R31B",
        model_version_id=VERSION_ID,
        param_map_json=[{"param": "x", "feature": "x"}],
        param_names_snapshot=["x"],
        is_enabled=True,
        updated_at=NOW,
        **_audit_fields(),
    )


def _mounted_app(
    *routers: APIRouter,
    recorder: _SpySession,
    container: Container | None = None,
    store: _SelectiveFailingStore | None = None,
) -> FastAPI:
    """挂载指定路由并注入测试依赖覆写。

    Args: routers, recorder, container, store。
    """
    app = FastAPI()
    register_exception_handlers(app)
    for router in routers:
        app.include_router(router)
    overrides = app.dependency_overrides
    overrides[app_deps.get_session] = lambda: recorder.as_session
    overrides[app_deps.get_caller] = lambda: FULL_CALLER
    if container is not None:
        app.state.container = container
        overrides[app_deps.get_container] = lambda: container
    if store is not None:
        overrides[app_deps.get_object_store] = lambda: cast(
            "ObjectStore", store
        )
    return app


def _publication_outputs() -> (
    tuple[schemas.ModelVersionOut, schemas.ModelDeploymentOut]
):
    """构造版本发布与工作流部署响应样例。"""
    nulls = ("unservable_reason", "description", "archived_at", "folder_id")
    shared: dict[str, Any] = {
        **dict.fromkeys(nulls),
        **{name: {} for name in ("metrics", "signature", "fingerprint")},
        **dict.fromkeys(("version", "model_version", "revision"), 1),
        **dict.fromkeys(("is_servable", "is_enabled"), True),
        **dict.fromkeys(("created_at", "updated_at"), NOW),
        **dict.fromkeys(("name", "model_name"), "发布模型"),
        **dict.fromkeys(("id", "model_version_id"), VERSION_ID),
        "pipeline_id": PIPELINE_ID,
        "run_id": RUN_ID,
        "code": "wf-r31b",
        "algo": "linear_regression",
        "task": "regression",
        "serving_channel": "json",
        "feature_keys": ["x"],
        "target_key": "y",
        "has_legacy_utc_time_features": False,
        "invoke_url": f"{PREFIX}/open-models/wf-r31b:predict",
        "signature_url": f"{PREFIX}/open-models/wf-r31b",
        "max_rows_per_call": 200,
        "rate_limit_per_minute": 60,
        "key_count": 0,
        "created_by_name": FULL_CALLER.username,
    }
    return (
        schemas.ModelVersionOut.model_validate(shared),
        schemas.ModelDeploymentOut.model_validate({**shared, "id": DEPLOY_ID}),
    )


def _patch_retire_guards(
    monkeypatch: pytest.MonkeyPatch,
    *,
    refs: int = 0,
    history_refs: int = 0,
    has_hvac: bool = False,
) -> None:
    """桩替换版本退役的实例锁与三类引用检查。

    Args: monkeypatch, refs, history_refs, has_hvac。
    """
    for target, member, value in (
        (model_service.state_crud, "lock_instance", None),
        (model_service.state_crud, "version_references", refs),
        (model_service.state_crud, "version_history_references", history_refs),
        (model_service, "has_workflow_version_bindings", has_hvac),
    ):
        monkeypatch.setattr(target, member, AsyncMock(return_value=value))


@pytest.mark.parametrize("is_rule", [False, True], ids=["model", "rule"])
async def test_retire_version_preserves_lock_order_and_concrete_table_lock(
    monkeypatch: pytest.MonkeyPatch, is_rule: bool
) -> None:
    """验证版本退役按工作流、实例、具体版本表顺序加锁。

    Args: monkeypatch, is_rule。
    """
    row, spy, events = _model_version(is_rule=is_rule), _SpySession(), []
    spy.get_results[(type(row), row.id)] = row

    def _trace(name: str, result: Any) -> Any:
        """构造记录步骤名并返回预设结果的异步桩。Args: name, result。"""

        async def _call(*_args: Any, **_kwargs: Any) -> Any:
            """记录调用顺序并返回结果。Args: _args, _kwargs。"""
            events.append(name)
            return result

        return _call

    steps = (
        (model_service, "require_version", "require", row),
        (model_service.pipeline_crud, "lock", "pipeline", row),
        (model_service.state_crud, "lock_instance", "instance", None),
        (model_service.state_crud, "version_references", "refs", 0),
        (model_service.state_crud, "version_history_references", "history", 0),
        (model_service, "has_workflow_version_bindings", "hvac", False),
    )
    for target, member, label, value in steps:
        monkeypatch.setattr(target, member, _trace(label, value))

    await model_service.retire_version(spy.as_session, VERSION_ID)
    assert events == [label for _, _, label, _ in steps]
    assert spy.calls == [
        ("get", (type(row), VERSION_ID, True, True)),
        ("delete", row),
        ("flush", None),
    ]


@pytest.mark.parametrize(
    ("is_locked", "refs", "history_refs", "has_hvac", "flush_err", "exc"),
    [
        (False, 0, 0, False, None, errors.ModelVersionNotFound),
        (True, 1, 0, False, None, errors.ModelVersionInUse),
        (True, 0, 1, False, None, errors.ModelVersionInUse),
        (True, 0, 0, True, None, errors.ModelVersionInUse),
        (
            True,
            0,
            0,
            False,
            _fk_error("fk_hvac_workflow_bindings_version"),
            errors.ModelVersionInUse,
        ),
        (True, 0, 0, False, _fk_error("fk_other"), IntegrityError),
    ],
    ids=["missing", "active", "history", "hvac", "hvac-fk", "other-fk"],
)
async def test_retire_locked_pipeline_version_guard_branches(
    monkeypatch: pytest.MonkeyPatch,
    is_locked: bool,
    refs: int,
    history_refs: int,
    has_hvac: bool,
    flush_err: Exception | None,
    exc: type[Exception],
) -> None:
    """验证已锁工作流版本退役覆盖缺失、引用与外键转换分支。

    Args: monkeypatch, is_locked, refs, history_refs, has_hvac,
        flush_err, exc。
    """
    row, spy = _model_version(is_rule=True), _SpySession(flush_error=flush_err)
    if is_locked:
        spy.get_results[(models.ModelingRuleVersion, VERSION_ID)] = row
    _patch_retire_guards(
        monkeypatch, refs=refs, history_refs=history_refs, has_hvac=has_hvac
    )
    with pytest.raises(exc):
        await model_service.retire_locked_pipeline_version(spy.as_session, row)


async def test_delete_run_reuses_locked_version_and_isolates_cleanup_prefixes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除运行复用已加载版本且两项提交后产物清理彼此隔离。

    Args: monkeypatch。
    """
    run, version, spy = _run_row(), _model_version(is_rule=True), _SpySession()
    spy.get_results[(models.ModelingRuleVersion, VERSION_ID)] = version
    lock_calls = 0

    async def fake_lock(
        _session: AsyncSession, pipeline_id: uuid.UUID
    ) -> object:
        """统计工作流行锁调用次数。Args: _session, pipeline_id。"""
        nonlocal lock_calls
        assert pipeline_id == PIPELINE_ID
        lock_calls += 1
        return object()

    async def forbid_require(*_args: Any, **_kwargs: Any) -> Any:
        """禁止删除运行重复预查版本。Args: _args, _kwargs。"""
        raise AssertionError("delete_run 不得重复调用 require_version")

    patch = monkeypatch.setattr
    patch(run_deletion, "require_run", AsyncMock(return_value=run))
    patch(run_deletion.pipeline_crud, "lock", fake_lock)
    patch(
        run_deletion.model_version_crud,
        "get_by_run",
        AsyncMock(return_value=version),
    )
    patch(model_service, "require_version", forbid_require)
    _patch_retire_guards(monkeypatch)
    run_prefix = artifact_store.run_prefix(str(RUN_ID))
    model_key = artifact_store.model_key(str(VERSION_ID))
    store = _SelectiveFailingStore(fail_prefix=run_prefix)
    result = await run_deletion.delete_run(
        spy.as_session, RUN_ID, cast("ObjectStore", store)
    )
    assert (result.id, lock_calls, store.attempted) == (RUN_ID, 1, [])
    await run_after_commit_hooks(spy.as_session)
    assert (store.attempted, store.deleted) == (
        [run_prefix, model_key],
        [model_key],
    )


async def test_delete_run_without_version_or_with_active_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无版本运行仅清理运行前缀并拒绝在途或待发布运行。

    Args: monkeypatch。
    """
    patch = monkeypatch.setattr
    patch(run_deletion.pipeline_crud, "lock", AsyncMock(return_value=object()))
    patch(
        run_deletion.model_version_crud,
        "get_by_run",
        AsyncMock(return_value=None),
    )
    for blocked in (
        _run_row(status="running"),
        _run_row(status="succeeded", publication_status="pending"),
    ):
        patch(run_deletion, "require_run", AsyncMock(return_value=blocked))
        with pytest.raises(management_errors.RunNotDeletable):
            await run_deletion.delete_run(
                _SpySession().as_session, RUN_ID, None
            )
    plain = _run_row(status="succeeded", publication_status="not_requested")
    patch(run_deletion, "require_run", AsyncMock(return_value=plain))
    spy, store = _SpySession(), _SelectiveFailingStore()
    await run_deletion.delete_run(
        spy.as_session, RUN_ID, cast("ObjectStore", store)
    )
    await run_after_commit_hooks(spy.as_session)
    assert store.deleted == [artifact_store.run_prefix(str(RUN_ID))]


async def test_require_run_graph_access_and_single_pass_operator_results(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证运行图权限校验与算子结果读取共用单次图解析并容忍畸形载荷。

    Args: monkeypatch。
    """
    hvac_nodes = [
        {"id": "src", "operator": "hvac_startup_events", "config": {}}
    ]
    hvac_run = _run_row(graph_snapshot={"nodes": hvac_nodes, "edges": []})
    monkeypatch.setattr(
        run_service, "require_run", AsyncMock(return_value=hvac_run)
    )
    with pytest.raises(PermissionDenied):
        await run_service.require_run_graph_access(
            _SpySession().as_session, RUN_ID, can_read_hvac=False
        )
    assert (
        await run_service.require_run_data_access(
            _SpySession().as_session, RUN_ID, can_read_hvac=True
        )
        is hvac_run
    )

    graph_nodes = [
        {"id": "src", "operator": "ledger_source", "config": {}},
        {"id": "eval", "operator": "regression_metrics", "config": {}},
    ]
    normal_run = _run_row(
        status="running", graph_snapshot={"nodes": graph_nodes, "edges": []}
    )
    recorded = models.ModelingNodeRun(
        id=uuid.uuid4(),
        run_id=RUN_ID,
        node_id="src",
        operator="ledger_source",
        alias="数据源",
        ordinal=0,
        status="succeeded",
        preview_truncated=False,
        preview_json={
            "bad port": {"shape": {"rows": 1}},
            "frame": {
                "shape": {"rows": 12, "cols": 3},
                "columns": [{"null_ratio": 0.25}, "bad"],
            },
            "metrics": {
                "metrics": {"r2": 0.91},
                "evaluation_sample_rows": 5,
                "evaluation_sample_key": "a" * 64,
            },
        },
        report_json={
            "blocks": [
                "bad",
                {"kind": 123, "payload": {}},
                {
                    "kind": "rows",
                    "payload": {
                        "before": 12,
                        "notes": [{"level": "alert"}, "bad"],
                    },
                },
                {
                    "kind": "breakdown",
                    "payload": {
                        "items": [{"key": "train_rows", "value": 9}, "bad"]
                    },
                },
            ]
        },
    )
    parse_calls = 0
    original_graph_of = presenters.graph_of

    def counting_graph_of(raw: dict[str, Any]) -> PipelineGraph:
        """记录工作流图解析次数并执行原始解析。Args: raw。"""
        nonlocal parse_calls
        parse_calls += 1
        return original_graph_of(raw)

    patch = monkeypatch.setattr
    patch(run_service, "require_run", AsyncMock(return_value=normal_run))
    patch(presenters, "graph_of", counting_graph_of)
    patch(
        operator_results.node_run_crud,
        "list_operator_results",
        AsyncMock(return_value=[recorded]),
    )

    out = await operator_results.read_operator_results(
        _SpySession().as_session, RUN_ID, can_read_hvac=True
    )
    assert (parse_calls, [step.node_id for step in out.steps]) == (
        1,
        ["src", "eval"],
    )
    assert out.steps[0].evaluation_sample_key == "a" * 64
    assert out.steps[0].metrics == {
        "frame.rows": 12,
        "frame.cols": 3,
        "frame.max_null_ratio": 0.25,
        "metrics.r2": 0.91,
        "metrics.test_rows": 5,
        "report.before": 12,
        "report.train_rows": 9,
        "report.alert_count": 1,
    }
    assert out.steps[1].status == "pending"


async def test_publication_context_reuses_publish_gate_and_preserves_route_auth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发布上下文复用发布持久门控、仅验权一次且保留路由权限声明。

    Args: monkeypatch。
    """
    recorder, store, marker = _SpySession(), _SelectiveFailingStore(), object()
    container = cast(
        "Container",
        SimpleNamespace(
            idempotency=IdempotencyStore(InMemoryCache(), "r31b-pub"),
            database=recorder,
            settings=SimpleNamespace(
                modeling_trusted_operator_accounts=frozenset(),
                modeling_stream="modeling:runs",
                modeling_group="modeling-workers",
                app_instance="platform-test",
            ),
            stream=SimpleNamespace(),
            object_store=cast("ObjectStore", store),
            model_inference=marker,
        ),
    )
    app = _mounted_app(
        modeling_models.versions,
        modeling_runs.router,
        recorder=recorder,
        container=container,
        store=store,
    )
    pub_paths = {
        f"{PREFIX}/modeling-model-versions",
        f"{PREFIX}/modeling-runs/{{run_id}}:deploy",
    }
    matched = [
        route
        for route in iter_routes(app)
        if route.path in pub_paths and "POST" in (route.methods or set())
    ]
    assert len(matched) == 2
    assert all(
        gate_two_requirement(route)
        == (frozenset({catalog.MODELING_PUBLISH}), "all")
        for route in matched
    )

    guard_calls = 0

    async def counting_guard() -> CallerContext:
        """统计单请求内发布权限校验执行次数。"""
        nonlocal guard_calls
        guard_calls += 1
        return FULL_CALLER

    app.dependency_overrides[modeling_deps.require_modeling_publish] = (
        counting_guard
    )
    seen: list[workflow_publication.PublicationContext] = []
    version_out, deploy_out = _publication_outputs()

    async def fake_pub(self: Any, _write: Any) -> schemas.ModelVersionOut:
        """记录版本发布上下文并返回样例。Args: _write。"""
        seen.append(self.context)
        return version_out

    async def fake_dep(self: Any, _write: Any) -> schemas.ModelDeploymentOut:
        """记录运行部署上下文并返回样例。Args: _write。"""
        seen.append(self.context)
        return deploy_out

    pub_cls = workflow_publication.VersionPublicationCommand
    dep_cls = workflow_publication.RunDeploymentCommand
    monkeypatch.setattr(pub_cls, "run", fake_pub)
    monkeypatch.setattr(dep_cls, "run", fake_dep)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("203.0.113.88", 9000)),
        base_url="http://testserver",
    ) as client:
        pub = await client.post(
            f"{PREFIX}/modeling-model-versions",
            json={"run_id": str(RUN_ID), "name": "发布模型"},
        )
        dep = await client.post(
            f"{PREFIX}/modeling-runs/{RUN_ID}:deploy", json={}
        )

    assert (pub.status_code, dep.status_code, guard_calls) == (201, 200, 2)
    expected = Actor(str(ACCOUNT_ID), FULL_CALLER.username, "203.0.113.88")
    assert [
        (item.actor, item.sessions, item.store, item.inference) for item in seen
    ] == [(expected, recorder, cast("ObjectStore", store), marker)] * 2


async def test_models_routes_call_formula_and_binding_services_directly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证注册公式与创建绑定路由直接委托底层服务并保持响应一致。

    Args: monkeypatch。
    """
    app = _mounted_app(
        modeling_models.versions,
        modeling_models.bindings,
        recorder=_SpySession(),
    )
    binding = _binding_row()
    formula = FormulaDefOut(
        id=uuid.uuid4(),
        code="FX_R31B",
        name="能耗模型",
        category="custom",
        expression="PREDICT('FX_R31B', {x})",
        params=[FormulaParamSpec(name="x", kind=PARAM_COLUMN)],
        description="由模型计算",
        is_builtin=False,
        is_enabled=True,
        signature="@FX_R31B(x)",
        created_at=NOW,
        updated_at=NOW,
    )
    reg_mock = AsyncMock(
        return_value=formula_registration.RegisteredFormula(formula, binding)
    )
    bind_mock = AsyncMock(return_value=binding)
    monkeypatch.setattr(formula_registration, "register_formula", reg_mock)
    monkeypatch.setattr(binding_service, "create_binding", bind_mock)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("198.51.100.9", 8080)),
        base_url="http://testserver",
    ) as client:
        reg = await client.post(
            f"{PREFIX}/modeling-model-versions/{VERSION_ID}:register-formula",
            json={"fx_code": "FX_R31B"},
        )
        bind = await client.post(
            f"{PREFIX}/modeling-bindings",
            json={"fx_code": "FX_R31B", "model_version_id": str(VERSION_ID)},
        )

    assert (reg.status_code, bind.status_code) == (201, 201)
    reg_data = reg.json()["data"]
    assert (
        reg_data["formula"]["code"],
        reg_data["binding"]["id"],
        reg_data["binding"]["is_orphaned"],
    ) == ("FX_R31B", str(BINDING_ID), False)
    assert reg_mock.await_args is not None
    assert reg_mock.await_args.kwargs == {
        "version_id": VERSION_ID,
        "fx_code": "FX_R31B",
        "actor": Actor(str(ACCOUNT_ID), FULL_CALLER.username),
    }
    assert bind.json()["data"]["id"] == str(BINDING_ID)
    assert bind_mock.await_args is not None
    assert bind_mock.await_args.kwargs == {
        "draft": binding_service.BindingDraft("FX_R31B", VERSION_ID),
        "actor": Actor(str(ACCOUNT_ID), FULL_CALLER.username, "198.51.100.9"),
    }


def test_inlined_fingerprint_dead_code_removal_and_guardrails() -> None:
    """验证内联指纹行为、死代码移除、正则共享与必须保留的护栏均成立。"""
    assert model_service.fingerprint(42, ["tbl_b", "tbl_a"]) == {
        "format_version": "1.0",
        "python": sys.version.split()[0],
        "numpy": numpy.__version__,
        "sklearn": sklearn.__version__,
        "rows": 42,
        "table_codes": ["tbl_a", "tbl_b"],
    }
    assert not any(
        hasattr(model_service, name)
        for name in ("_metrics_of", "register_formula", "bind")
    )
    with pytest.raises(ModuleNotFoundError):
        importlib.import_module(
            "platform_server.apps.modeling.services.version_fingerprint"
        )
    assert frame_export.SAFE_KEY_SEGMENT is artifact_store.SAFE_KEY_SEGMENT
    assert frame_export.frame_key("run-1", "node_1", "frame").endswith(
        "/node_1.frame.csv"
    )
    with pytest.raises(ValueError, match="端口标识"):
        frame_export.frame_key("run-1", "node_1", "../bad")
    assert not any(
        hasattr(frame_export, name) for name in ("to_csv", "Download", "fetch")
    )
    assert not any(
        hasattr(model_version_crud, name)
        for name in ("page", "published_run_ids")
    )
    assert callable(constraints.violates)
    assert callable(model_provider.artifact_io.fetch)
