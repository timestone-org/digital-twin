"""验证建模写入依赖装配、权限依赖复用、来源地址审计与持久命令回放契约。"""

import inspect
import uuid
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from contract.test_route_matrix import gate_two_requirement, iter_routes
from fastapi import FastAPI, Request, Response
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.errors import AppError, ValidationFailed
from lib.errors.handlers import register_exception_handlers
from lib.idempotency import IdempotencyStore
from lib.objectstore import ObjectStore
from lib.stream import StreamLike
from lib.testing import InMemoryCache
from platform_server.apps.modeling import (
    catalog,
    command_deps,
    command_errors,
    configuration_deps,
    schemas,
)
from platform_server.apps.modeling import deps as modeling_deps
from platform_server.apps.modeling.api import (
    ROUTERS,
    modeling_instances,
    modeling_models,
    modeling_templates,
)
from platform_server.apps.modeling.models import ModelingCommand
from platform_server.apps.modeling.models.operator_audit import (
    ModelingOperatorAudit,
)
from platform_server.apps.modeling.schemas import command as cmd_schemas
from platform_server.apps.modeling.schemas import model as model_schemas
from platform_server.apps.modeling.schemas import template as tpl_schemas
from platform_server.apps.modeling.schemas import transfer as transfer_schemas
from platform_server.apps.modeling.services import (
    Actor,
    binding_service,
    command_gate,
    command_policy,
    deployment_service,
    deployment_switch,
    instance_lifecycle,
    instance_service,
    management_state,
    model_folder,
    model_service,
    operator_audit,
    pipeline_service,
    pipeline_transfer,
    run_deletion,
    run_service,
    task_replay,
    template_service,
)
from platform_server.apps.modeling.services.command_gate import (
    DurableModelingGate,
)
from platform_server.container import Container
from platform_server.deps import (
    get_caller,
    get_container,
    get_idempotency_key,
    get_object_store,
    get_session,
)
from unit.modeling_fakes import linear_graph

NOW = datetime(2026, 12, 28, 12, 0, tzinfo=UTC)  # 固定测试时间
ACCOUNT_ID = uuid.UUID("0198f400-0000-7000-8000-000000000001")  # 测试账号标识
RESOURCE_ID = uuid.UUID("0198f400-0000-7000-8000-000000000002")  # 测试资源标识
TEMPLATE_ID = uuid.UUID("0198f400-0000-7000-8000-000000000003")  # 测试模板标识
VERSION_ID = uuid.UUID("0198f400-0000-7000-8000-000000000004")  # 测试版本标识
COMMAND_ID = uuid.UUID("0198f400-0000-7000-8000-000000000005")  # 测试命令标识
PREFIX = "/api/v1/platform"  # 平台接口前缀
MANAGE = catalog.MODELING_MANAGE  # 建模管理权限字面量
PUBLISH = catalog.MODELING_PUBLISH  # 建模发布权限字面量
FULL_CALLER = CallerContext(  # 持有全部建模权限的调用者
    user_id=ACCOUNT_ID,
    username="modeling-tester",
    role="admin",
    permissions=frozenset(
        {catalog.MODELING_VIEW, MANAGE, catalog.MODELING_RUN, PUBLISH}
    ),
)
NON_IDEMPOTENT_ROUTES = [  # 不声明幂等键的非幂等、只读与停用路由清单
    ("/modeling-pipelines/{pipeline_id}", "PATCH", MANAGE),
    ("/modeling-pipelines/{pipeline_id}", "DELETE", MANAGE),
    ("/modeling-pipelines/{pipeline_id}:validate", "POST", MANAGE),
    ("/modeling-pipelines:inspect-import", "POST", MANAGE),
    ("/modeling-pipelines/{pipeline_id}:export", "POST", MANAGE),
    ("/modeling-templates/{template_id}", "PATCH", MANAGE),
    ("/modeling-templates/{template_id}", "DELETE", MANAGE),
    ("/modeling-deployments/{deployment_id}/api-keys", "POST", PUBLISH),
    (
        "/modeling-deployments/{deployment_id}/api-keys/{key_id}:revoke",
        "POST",
        PUBLISH,
    ),
]
DURABLE_GATE_DEPS = frozenset(  # 返回持久命令门控的依赖入口集合
    {
        modeling_deps.get_durable_manage_context,
        modeling_deps.get_instance_write_context,
        modeling_deps.get_publish_context,
    }
)


class _RecordingSession:
    """记录审计写入并支持嵌套事务与独立短事务的会话替身。"""

    def __init__(self) -> None:
        """初始化已添加对象列表。"""
        self.added: list[object] = []

    def add(self, row: object) -> None:
        """记录写入会话的对象。Args: row。"""
        self.added.append(row)

    @asynccontextmanager
    async def begin_nested(self) -> AsyncIterator[None]:
        """提供无副作用的嵌套事务上下文。"""
        yield

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """返回自身作为短事务会话替身。"""
        yield cast("AsyncSession", self)


def _as_session(recorder: _RecordingSession | None = None) -> AsyncSession:
    """构造异步会话替身。Args: recorder。"""
    return cast("AsyncSession", recorder or _RecordingSession())


def _fake_container(
    *,
    trusted_accounts: frozenset[uuid.UUID] = frozenset(),
    sessions: _RecordingSession | None = None,
) -> Container:
    """构造建模依赖装配容器替身。Args: trusted_accounts, sessions。"""
    settings = SimpleNamespace(
        modeling_trusted_operator_accounts=trusted_accounts,
        modeling_stream="modeling:runs",
        modeling_group="modeling-workers",
        app_instance="platform-test",
    )
    empty = SimpleNamespace()
    return cast(
        "Container",
        SimpleNamespace(
            idempotency=IdempotencyStore(InMemoryCache(), "modeling-r29a"),
            database=sessions or _RecordingSession(),
            settings=settings,
            stream=cast("StreamLike", empty),
            object_store=cast("ObjectStore", empty),
            model_inference=empty,
        ),
    )


def _fake_request(
    *,
    body: bytes = b"{}",
    client_host: str | None = "10.0.0.9",
    headers: list[tuple[bytes, bytes]] | None = None,
) -> Request:
    """构造带客户端地址的请求。Args: body, client_host, headers。"""
    scope: dict[str, Any] = {
        "type": "http",
        "method": "POST",
        "path": f"{PREFIX}/modeling-instances",
        "headers": headers or [],
        "client": (client_host, 12345) if client_host is not None else None,
        "app": FastAPI(),
    }

    async def receive() -> dict[str, Any]:
        """返回预设请求体消息。"""
        return {"type": "http.request", "body": body, "more_body": False}

    return Request(scope, receive)


def _async_returning[T](value: T) -> Callable[..., Coroutine[Any, Any, T]]:
    """构造返回固定值的异步桩函数。Args: value。"""

    async def _stub(*_args: Any, **_kwargs: Any) -> T:
        """返回预设值。Args: _args, _kwargs。"""
        return value

    return _stub


def _dependency_calls(route: APIRoute) -> list[object]:
    """收集路由依赖树中的全部可调用依赖。Args: route。"""
    calls: list[object] = []
    pending = list(route.dependant.dependencies)
    while pending:
        dependency = pending.pop()
        calls.append(dependency.call)
        pending.extend(dependency.dependencies)
    return calls


def _route_for(app: FastAPI, path: str, method: str) -> APIRoute:
    """按路径与方法定位路由定义。Args: app, path, method。"""
    return next(
        route
        for route in iter_routes(app)
        if route.path == path and method in (route.methods or set())
    )


def _samples() -> dict[str, Any]:
    """构造建模路由出参样例集合。"""
    graph = linear_graph()
    shared: dict[str, Any] = {
        **dict.fromkeys(["description", "folder_id", "unservable_reason"]),
        **dict.fromkeys(["latest_run", "started_at", "finished_at"]),
        **dict.fromkeys(["duration_ms", "row_count", "error_text"]),
        **dict.fromkeys(["expires_at", "last_used_at"]),
        **dict.fromkeys(
            ["is_orphaned", "is_source_truncated", "is_keeping_frames"], False
        ),
        **dict.fromkeys(
            ["id", "pipeline_id", "run_id", "deployment_id"], RESOURCE_ID
        ),
        **dict.fromkeys(
            ["version", "revision", "template_version", "model_version"], 1
        ),
        **dict.fromkeys(["is_enabled", "is_servable"], True),
        **dict.fromkeys(["created_at", "updated_at", "revoked_at"], NOW),
        "template_id": TEMPLATE_ID,
        "model_version_id": VERSION_ID,
        "code": "r29a-code",
        "name": "样例",
        "node_count": 2,
        "source_table_codes": ["energy"],
        "graph": graph,
        "task": "regression",
        "template_name": "模板",
        "model_name": "能耗",
        "invoke_url": f"{PREFIX}/open-models/dep-r29a:predict",
        "signature_url": f"{PREFIX}/open-models/dep-r29a",
        "max_rows_per_call": 200,
        "rate_limit_per_minute": 60,
        "key_count": 0,
        "status": "pending",
        "trigger": "manual",
        "algo": "linear_regression",
        "serving_channel": "json",
        "feature_keys": ["x"],
        "target_key": "y",
        "fx_code": "FX_ENERGY",
        "param_map": [],
        "usages": [],
        "key_prefix": "mk_",
        "created_by_name": FULL_CALLER.username,
    }
    doc = transfer_schemas.PipelineTransferDocument(
        format_version="1.0",
        pipeline=transfer_schemas.TransferPipeline(
            code="pipe-r29a", name="流", graph=graph
        ),
        operators=[],
    )
    models: dict[str, Any] = {
        "pipeline": schemas.PipelineOut,
        "instance": tpl_schemas.ModelingInstanceOut,
        "run": schemas.RunOut,
        "impact": schemas.ModelBindingImpactOut,
        "key": schemas.ModelApiKeyOut,
    }
    return {
        **{name: cls.model_validate(shared) for name, cls in models.items()},
        "binding": SimpleNamespace(**shared, param_map_json=[]),
        "template": tpl_schemas.ModelingTemplateOut.model_validate(
            {**shared, "id": TEMPLATE_ID}
        ),
        "deployment": schemas.ModelDeploymentOut.model_validate(
            {**shared, "code": "dep-r29a"}
        ),
        "version": schemas.ModelVersionOut.model_validate(
            {**shared, "id": VERSION_ID}
        ),
        "folder": model_schemas.ModelVersionFolderOut(
            id=RESOURCE_ID, name="文件夹"
        ),
        "document": doc,
        "inspection": transfer_schemas.PipelineImportInspection(
            document=doc,
            can_import=True,
            issues=[],
            source_table_codes=["energy"],
            node_count=2,
            edge_count=1,
        ),
    }


def _mounted_app(session: _RecordingSession | None = None) -> FastAPI:
    """挂载全部建模路由并注入容器、会话与调用者替身。Args: session。"""
    recorder = session or _RecordingSession()
    container = _fake_container(sessions=recorder)
    app = FastAPI()
    register_exception_handlers(app)
    for router in ROUTERS:
        app.include_router(router)
    app.state.container = container
    app.dependency_overrides[get_container] = lambda: container
    app.dependency_overrides[get_session] = lambda: _as_session(recorder)
    app.dependency_overrides[get_caller] = lambda: FULL_CALLER
    app.dependency_overrides[get_object_store] = lambda: container.object_store
    return app


def _command_row(
    scope: str, key: str, request_hash: str, payload: dict[str, Any]
) -> ModelingCommand:
    """构造成功态持久命令记录。Args: scope, key, request_hash, payload。"""
    return ModelingCommand(
        id=COMMAND_ID,
        account_user_id=ACCOUNT_ID,
        scope=scope,
        key_hash=command_policy.hash_key(key),
        request_hash=request_hash,
        state="succeeded",
        http_status=201,
        result_json=payload,
        trace_id="",
    )


def _make_gate(
    *, store: IdempotencyStore | None = None, source_ip: str | None = None
) -> DurableModelingGate:
    """构造测试用持久命令门控。Args: store, source_ip。"""
    recorder = _RecordingSession()
    return DurableModelingGate(
        idempotency=store or IdempotencyStore(InMemoryCache(), "gate-test"),
        idempotency_key=None,
        caller=FULL_CALLER,
        session=_as_session(recorder),
        sessions=recorder,
        request_hash="a" * 64,
        on_command=lambda _command_id: None,
        clock=lambda: NOW,
        operator=operator_audit.OperatorIdentity(
            ACCOUNT_ID, "ext-op", source_ip
        ),
    )


def test_durable_gate_actor_reuses_caller_and_operator_source_ip() -> None:
    """验证持久命令门控的 actor 属性精确映射调用者与来源地址。"""
    for source_ip in ("10.20.30.40", None):
        assert _make_gate(source_ip=source_ip).actor == Actor(
            str(ACCOUNT_ID), FULL_CALLER.username, source_ip
        )


def _client(app: FastAPI, host: str = "127.0.0.1") -> httpx.AsyncClient:
    """构造绑定 ASGI 应用与来源地址的异步客户端。Args: app, host。"""
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=(host, 8080)),
        base_url="http://testserver",
    )


async def test_flattened_command_gate_and_deps_assembly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证扁平化命令门控装配、返回类型与私有包装清理。Args: monkeypatch。"""
    assert not hasattr(modeling_deps, "_get_instance_write_gate")
    assert not hasattr(modeling_deps, "_get_publish_gate")
    assert not hasattr(configuration_deps, "get_instance_write")
    assert not hasattr(configuration_deps, "get_instance_publish")
    assert all(
        inspect.signature(factory).return_annotation is DurableModelingGate
        for factory in DURABLE_GATE_DEPS
    )
    recorder = _RecordingSession()
    container = _fake_container(
        trusted_accounts=frozenset({ACCOUNT_ID}), sessions=recorder
    )
    monkeypatch.setattr(command_deps, "get_container", lambda _r: container)
    response = Response()
    request = _fake_request(
        body=b'{"name":"demo"}',
        client_host="192.168.1.7",
        headers=[(b"x-modeling-operator-id", b"op-7")],
    )
    session = _as_session(recorder)
    expected_actor = Actor(str(ACCOUNT_ID), FULL_CALLER.username, "192.168.1.7")
    for factory in DURABLE_GATE_DEPS:
        built = await factory(
            request,
            response,
            container,
            FULL_CALLER,
            "idem-1",
            session,
            recorder,
        )
        assert isinstance(built, DurableModelingGate)
        assert (built.actor, built.operator.external_operator_id) == (
            expected_actor,
            "op-7",
        )
        built.on_command(str(COMMAND_ID))
    assert response.headers["Modeling-Command-Id"] == str(COMMAND_ID)
    fallback = command_deps.get_operator_identity(request, FULL_CALLER)
    assert (fallback.external_operator_id, fallback.source_ip) == (
        "op-7",
        "192.168.1.7",
    )
    dup_headers = [
        (b"x-modeling-operator-id", b"first"),
        (b"x-modeling-operator-id", b"second"),
    ]
    with pytest.raises(ValidationFailed):
        command_deps.get_operator_identity(
            _fake_request(headers=dup_headers), FULL_CALLER
        )
    assert configuration_deps.get_manage_actor(
        _fake_request(client_host=None), FULL_CALLER
    ) == Actor(str(ACCOUNT_ID), FULL_CALLER.username, None)


async def test_shared_permission_dependencies_deduplicate_per_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证共享权限校验对象按身份复用且每请求仅执行一次。Args: monkeypatch。"""
    sample_run = _samples()["run"]
    monkeypatch.setattr(run_service, "start_run", _async_returning(sample_run))
    monkeypatch.setattr(
        instance_lifecycle, "train_instance", _async_returning(sample_run)
    )
    app = _mounted_app()
    run_guard = modeling_deps.require_modeling_run
    publish_guard = modeling_deps.require_modeling_publish
    for suffix, method, guard, expected_count in (
        ("/modeling-pipelines/{pipeline_id}:run", "POST", run_guard, 2),
        ("/modeling-instances/{instance_id}:train", "POST", run_guard, 2),
        ("/modeling-model-versions", "POST", publish_guard, 2),
        ("/modeling-runs/{run_id}:deploy", "POST", publish_guard, 2),
        ("/modeling-pipelines/{pipeline_id}/schedule", "PUT", run_guard, 1),
    ):
        calls = _dependency_calls(_route_for(app, f"{PREFIX}{suffix}", method))
        assert sum(1 for call in calls if call is guard) == expected_count

    call_count = 0

    async def counting_run_guard() -> CallerContext:
        """记录运行权限依赖的调用次数。"""
        nonlocal call_count
        call_count += 1
        return FULL_CALLER

    app.dependency_overrides[run_guard] = counting_run_guard
    async with _client(app) as client:
        body = {"trigger": "manual"}
        run_reply = await client.post(
            f"{PREFIX}/modeling-pipelines/{RESOURCE_ID}:run", json=body
        )
        train_reply = await client.post(
            f"{PREFIX}/modeling-instances/{RESOURCE_ID}:train", json=body
        )
    assert (run_reply.status_code, train_reply.status_code, call_count) == (
        202,
        202,
        2,
    )


@pytest.mark.parametrize(
    ("suffix", "method", "permission"), NON_IDEMPOTENT_ROUTES
)
def test_non_idempotent_routes_omit_idempotency_and_keep_permissions(
    suffix: str, method: str, permission: str
) -> None:
    """验证非幂等与只读路由省略幂等键并保留权限码。

    Args: suffix, method, permission。
    """
    app = _mounted_app()
    path = f"{PREFIX}{suffix}"
    route = _route_for(app, path, method)
    assert get_idempotency_key not in _dependency_calls(route)
    assert gate_two_requirement(route) == (frozenset({permission}), "all")
    params = app.openapi()["paths"][path][method.lower()].get("parameters", [])
    headers = {p["name"].lower() for p in params if p.get("in") == "header"}
    assert "idempotency-key" not in headers


def _capturing[T](
    captured: list[Actor], value: T
) -> Callable[..., Coroutine[Any, Any, T]]:
    """构造记录末尾 Actor 参数并返回固定值的异步桩。Args: captured, value。"""

    async def _stub(*args: Any) -> T:
        """记录操作人并返回预设值。Args: args。"""
        captured.append(cast("Actor", args[-1]))
        return value

    return _stub


async def test_template_write_routes_preserve_source_ip_and_task_replay(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模板发布保留 run_task_once 且全部模板写路由保留来源地址。

    Args: monkeypatch。
    """
    sample_template = _samples()["template"]
    captured: list[Actor] = []
    run_task_calls = 0
    original = task_replay.run_task_once

    async def spy_run_task_once(
        session: AsyncSession, gate: Any, command: Any
    ) -> Any:
        """记录 run_task_once 调用并委托执行。Args: session, gate, command。"""
        nonlocal run_task_calls
        run_task_calls += 1
        return await original(session, gate, command)

    patch = monkeypatch.setattr
    patch(modeling_templates, "run_task_once", spy_run_task_once)
    for attr_name in ("create_template", "update_template"):
        patch(
            template_service, attr_name, _capturing(captured, sample_template)
        )
    patch(template_service, "delete_template", _capturing(captured, None))
    app = _mounted_app()
    async with _client(app, "198.51.100.42") as client:
        tpl_url = f"{PREFIX}/modeling-templates/{TEMPLATE_ID}"
        created = await client.post(
            f"{PREFIX}/modeling-templates",
            json={"pipeline_id": str(RESOURCE_ID), "name": "模板"},
        )
        patched = await client.patch(tpl_url, json={"is_enabled": False})
        deleted = await client.delete(tpl_url)

    expected = Actor(str(ACCOUNT_ID), FULL_CALLER.username, "198.51.100.42")
    assert (
        created.status_code,
        patched.status_code,
        deleted.status_code,
        run_task_calls,
    ) == (201, 200, 204, 1)
    assert captured == [expected] * 3
    names = (
        "TaskCommand run_task_once TaskReceipt requires_task payload_with_task"
    )
    assert all(hasattr(task_replay, name) for name in names.split())


async def test_create_and_deploy_instance_call_durable_run_once_directly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建与部署实例直接走持久门控且审计记录新建资源标识。

    Args: monkeypatch。
    """

    async def forbid_run_task_once(*_args: Any, **_kwargs: Any) -> Any:
        """阻止实例持久写路径调用冗余包装函数。Args: _args, _kwargs。"""
        raise AssertionError("不得调用 run_task_once")

    patch = monkeypatch.setattr
    patch(task_replay, "run_task_once", forbid_run_task_once)
    assert not hasattr(modeling_instances, "run_task_once")
    assert not hasattr(modeling_instances, "TaskCommand")

    samples = _samples()
    captured: list[Actor] = []
    patch(
        instance_service,
        "create_instance",
        _capturing(captured, samples["instance"]),
    )
    patch(
        instance_lifecycle,
        "deploy_instance",
        _capturing(captured, samples["deployment"]),
    )
    recorder = _RecordingSession()
    app = _mounted_app(recorder)

    inst_body = {"template_id": str(TEMPLATE_ID), "code": "i1", "name": "例"}
    dep_body = {"model_version_id": str(VERSION_ID), "code": "d1", "name": "署"}
    async with _client(app, "192.0.2.10") as client:
        created = await client.post(
            f"{PREFIX}/modeling-instances", json=inst_body
        )
        deployed = await client.post(
            f"{PREFIX}/modeling-instances/{RESOURCE_ID}:deploy", json=dep_body
        )

    assert created.status_code == deployed.status_code == 201
    assert created.headers["Location"].endswith(str(RESOURCE_ID))
    assert deployed.headers["Location"].endswith(str(RESOURCE_ID))
    assert (
        captured
        == [Actor(str(ACCOUNT_ID), FULL_CALLER.username, "192.0.2.10")] * 2
    )
    audits = [r for r in recorder.added if isinstance(r, ModelingOperatorAudit)]
    assert [(r.operation, r.resource_id) for r in audits] == [
        ("create_instance", RESOURCE_ID),
        ("deploy_instance", RESOURCE_ID),
    ]


async def test_durable_replay_backfills_missing_task_and_serving_urls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证持久命令回放补齐缺失任务与地址字段。Args: monkeypatch。"""
    samples = _samples()
    monkeypatch.setattr(
        instance_service, "get_instance", _async_returning(samples["instance"])
    )
    monkeypatch.setattr(
        model_service, "get_version", _async_returning(samples["version"])
    )
    inst_json = samples["instance"].model_dump(mode="json", by_alias=True)
    del inst_json["task"]
    inst_row = _command_row(
        "modeling.create_instance", "inst-key", "h" * 64, inst_json
    )
    replayed_inst = await command_gate._replay(
        _as_session(), inst_row, "h" * 64, tpl_schemas.ModelingInstanceOut
    )
    assert (replayed_inst.id, replayed_inst.task) == (RESOURCE_ID, "regression")

    dep_json = samples["deployment"].model_dump(mode="json", by_alias=True)
    for field_name in ("task", "invoke_url", "signature_url"):
        del dep_json[field_name]
    dep_row = _command_row(
        f"modeling.deploy_instance.{RESOURCE_ID}", "dep-key", "d" * 64, dep_json
    )
    replayed_dep = await command_gate._replay(
        _as_session(), dep_row, "d" * 64, schemas.ModelDeploymentOut
    )
    assert (
        replayed_dep.task,
        replayed_dep.invoke_url,
        replayed_dep.signature_url,
    ) == (
        "regression",
        f"{PREFIX}/open-models/dep-r29a:predict",
        f"{PREFIX}/open-models/dep-r29a",
    )

    store = IdempotencyStore(InMemoryCache(), "legacy-check")
    gate = _make_gate(store=store)
    for key, scope, payload, result_cls in (
        (
            "k1",
            "modeling.create_instance",
            inst_json,
            tpl_schemas.ModelingInstanceOut,
        ),
        (
            "k2",
            f"modeling.deploy_instance.{RESOURCE_ID}",
            dep_json,
            schemas.ModelDeploymentOut,
        ),
    ):
        await store.run_once(
            endpoint=scope,
            key=key,
            caller=ACCOUNT_ID,
            model=task_replay.TaskReceipt,
            action=_async_returning(task_replay.TaskReceipt(payload)),
        )
        with pytest.raises(command_errors.LegacyCommandConflict):
            await gate._check_legacy(key, scope, result_cls)


async def test_durable_routes_drop_redundant_session_and_forward_write_actor(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证持久写路由去掉冗余会话依赖并正常转发调用。Args: monkeypatch。"""
    samples = _samples()
    cmd_out = cmd_schemas.CommandResourceOut(id=RESOURCE_ID)

    async def gone_key(*_args: Any, **_kwargs: Any) -> Any:
        """返回停用部署密钥的 410 异常。Args: _args, _kwargs。"""
        error = AppError("请使用用户 APIKey 调用模型")
        error.http_status = 410
        raise error

    check_out = schemas.GraphCheckOut(is_valid=True, issues=[])
    for target, method_name, output in (
        (model_folder, "create_folder", samples["folder"]),
        (model_folder, "rename_folder", samples["folder"]),
        (instance_service, "configure_instance", samples["instance"]),
        (management_state, "set_instance_archive", samples["instance"]),
        (management_state, "set_version_archive", samples["version"]),
        (deployment_switch, "switch_deployment", samples["deployment"]),
        (deployment_switch, "rollback_deployment", samples["deployment"]),
        (deployment_service, "create_deployment", samples["deployment"]),
        (deployment_service, "update_deployment", samples["deployment"]),
        (deployment_service, "delete_deployment_command", cmd_out),
        (deployment_service, "revoke_key", samples["key"]),
        (model_service, "update_version_metadata", samples["version"]),
        (model_service, "retire_version_command", cmd_out),
        (binding_service, "create_binding", samples["binding"]),
        (model_service, "update_binding", samples["impact"]),
        (modeling_models, "delete_binding", None),
        (pipeline_service, "update_pipeline", samples["pipeline"]),
        (pipeline_service, "delete_pipeline", None),
        (pipeline_service, "check_pipeline", check_out),
        (template_service, "create_workflow", samples["pipeline"]),
        (pipeline_transfer, "inspect_import", samples["inspection"]),
        (pipeline_transfer, "import_pipeline", samples["pipeline"]),
        (pipeline_transfer, "export_pipeline", samples["document"]),
        (run_deletion, "delete_run", cmd_out),
        (run_service, "cancel_run", samples["run"]),
    ):
        monkeypatch.setattr(target, method_name, _async_returning(output))
    monkeypatch.setattr(deployment_service, "create_key", gone_key)

    app = _mounted_app()
    durable_routes = [
        route
        for route in iter_routes(app)
        if DURABLE_GATE_DEPS & set(_dependency_calls(route))
    ]
    assert len(durable_routes) >= 28
    assert all(
        "session" not in inspect.signature(route.endpoint).parameters
        for route in durable_routes
    )

    doc = samples["document"].model_dump(mode="json")
    rid, vid, tid = str(RESOURCE_ID), str(VERSION_ID), str(TEMPLATE_ID)
    config = {"expected_revision": 1, "configuration": {"nodes": {}}}
    sw_body = {"expected_revision": 1, "model_version_id": vid}
    rb_body = {"expected_revision": 2, "switch_id": rid}
    dep_body = {"code": "dep-r29a", "model_version_id": vid, "name": "部署"}
    bind_body = {"fx_code": "FX_ENERGY", "model_version_id": vid}
    wf_body = {"code": "pipe-r29a", "name": "流"}
    imp_body = {"document": doc, **wf_body}
    folders = "/modeling-model-versions/folders"
    deps = f"/modeling-deployments/{rid}"
    vers = f"/modeling-model-versions/{vid}"
    insts = f"/modeling-instances/{rid}"
    pipes = f"/modeling-pipelines/{rid}"
    cases: list[tuple[str, str, dict[str, Any] | None, int]] = [
        ("POST", folders, {"name": "A"}, 201),
        ("PATCH", f"{folders}/{rid}", {"name": "B"}, 200),
        ("PUT", f"{insts}/configuration", config, 200),
        ("POST", f"{insts}:archive", {}, 200),
        ("POST", f"{insts}:restore", {}, 200),
        ("POST", f"{vers}:archive", None, 200),
        ("POST", f"{vers}:restore", None, 200),
        ("POST", f"{deps}:switch", sw_body, 200),
        ("POST", f"{deps}:rollback", rb_body, 200),
        ("POST", "/modeling-deployments", dep_body, 201),
        ("PATCH", deps, {"name": "改名"}, 200),
        ("DELETE", deps, None, 204),
        ("POST", f"{deps}/api-keys", {"name": "停"}, 410),
        ("POST", f"{deps}/api-keys/{rid}:revoke", None, 200),
        ("PATCH", vers, {"name": "改名"}, 200),
        ("DELETE", vers, None, 204),
        ("POST", "/modeling-bindings", bind_body, 201),
        ("PATCH", f"/modeling-bindings/{rid}", {"is_enabled": False}, 200),
        ("DELETE", f"/modeling-bindings/{rid}", None, 204),
        ("PATCH", pipes, {"name": "新名"}, 200),
        ("DELETE", pipes, None, 204),
        ("POST", f"{pipes}:validate", None, 200),
        ("POST", f"/modeling-templates/{tid}:create-workflow", wf_body, 201),
        ("POST", "/modeling-pipelines:inspect-import", doc, 200),
        ("POST", "/modeling-pipelines:import", imp_body, 201),
        ("POST", f"{pipes}:export", None, 200),
        ("DELETE", f"/modeling-runs/{rid}", None, 204),
        ("POST", f"/modeling-runs/{rid}:cancel", None, 200),
    ]
    async with _client(app) as client:
        for method, suffix, body, expected_status in cases:
            reply = await client.request(method, f"{PREFIX}{suffix}", json=body)
            assert reply.status_code == expected_status, (method, suffix)
