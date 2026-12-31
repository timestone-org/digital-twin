"""验证大屏正交写依赖拆分、OpenAPI 幂等头边界与 3D 预演跳过幂等门控契约。"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import FastAPI, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web.write_gate import WriteGate
from platform_server import deps as platform_deps
from platform_server.apps.dashboard import deps as dashboard_deps
from platform_server.apps.dashboard.api import (
    ROUTERS as DASHBOARD_ROUTERS,
)
from platform_server.apps.dashboard.api import (
    dashboard_authoring_ops,
    dashboard_bindings,
    dashboard_nodes,
    dashboard_p2_ops,
    dashboard_projects,
    dashboard_snapshots,
    dashboard_templates,
    dashboard_thumbnails,
    dashboard_twin2d_ops,
    dashboards,
    project_themes,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_MANAGE,
)
from platform_server.apps.dashboard.schemas.authoring_ops import (
    ArrangeNodesIn,
    CloneNodesIn,
    MutateConfigRowsIn,
)
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dAlignIn,
    Twin2dPipeIn,
    Twin2dStyleManageIn,
)
from platform_server.apps.dashboard.schemas.twin3d_ops import (
    Twin3dOpIn,
    Twin3dOpsIn,
)
from platform_server.apps.dashboard.services import (
    ValidationContext,
    arrange_service,
    binding_service,
    config_row_service,
    dashboard_service,
    layout_service,
    node_clone_service,
    node_service,
    project_service,
    snapshot_service,
    template_service,
    theme_service,
    thumbnail_service,
    twin2d_layout_service,
    twin2d_pipe_service,
    twin2d_style_service,
    twin3d_service,
)
from platform_server.container import Container
from platform_server.deps import REQUIRED_CODES_ATTR
from platform_server.settings import API_PREFIX

RouteKey = tuple[str, str]

CATEGORY_A_ROUTES: dict[RouteKey, str] = {  # 仅需权限守卫的写删端点
    ("PATCH", f"{API_PREFIX}/dashboards/{{dashboard_id}}"): DASHBOARD_EDIT,
    ("DELETE", f"{API_PREFIX}/dashboards/{{dashboard_id}}"): DASHBOARD_MANAGE,
    (
        "PATCH",
        f"{API_PREFIX}/dashboard-projects/{{project_id}}",
    ): DASHBOARD_MANAGE,
    (
        "DELETE",
        f"{API_PREFIX}/dashboard-projects/{{project_id}}",
    ): DASHBOARD_MANAGE,
    (
        "PATCH",
        f"{API_PREFIX}/dashboard-projects/{{project_id}}/themes/{{theme_id}}",
    ): DASHBOARD_EDIT,
    (
        "DELETE",
        f"{API_PREFIX}/dashboard-projects/{{project_id}}/themes/{{theme_id}}",
    ): DASHBOARD_EDIT,
    ("DELETE", f"{API_PREFIX}/dashboard-nodes/{{node_id}}"): DASHBOARD_EDIT,
    (
        "DELETE",
        f"{API_PREFIX}/dashboard-templates/{{template_id}}",
    ): DASHBOARD_MANAGE,
    (
        "PUT",
        f"{API_PREFIX}/dashboards/{{dashboard_id}}/thumbnail",
    ): DASHBOARD_EDIT,
}

CATEGORY_B_ROUTES: dict[RouteKey, str] = {  # 仅需权限与校验上下文的非幂等端点
    (
        "POST",
        f"{API_PREFIX}/dashboards/{{dashboard_id}}:replace-layout",
    ): DASHBOARD_EDIT,
    ("PATCH", f"{API_PREFIX}/dashboard-nodes/{{node_id}}"): DASHBOARD_EDIT,
    (
        "PATCH",
        f"{API_PREFIX}/dashboard-bindings/{{binding_id}}",
    ): DASHBOARD_EDIT,
    (
        "DELETE",
        f"{API_PREFIX}/dashboard-bindings/{{binding_id}}",
    ): DASHBOARD_EDIT,
}

GATE_ONLY_ROUTES: dict[RouteKey, tuple[object, str]] = {  # 仅需写门控的端点
    ("POST", f"{API_PREFIX}/dashboards"): (
        dashboard_deps.get_manage_gate,
        DASHBOARD_MANAGE,
    ),
    ("POST", f"{API_PREFIX}/dashboard-projects"): (
        dashboard_deps.get_manage_gate,
        DASHBOARD_MANAGE,
    ),
    ("POST", f"{API_PREFIX}/dashboard-projects/{{project_id}}/themes"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:publish"): (
        dashboard_deps.get_manage_gate,
        DASHBOARD_MANAGE,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:unpublish"): (
        dashboard_deps.get_manage_gate,
        DASHBOARD_MANAGE,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}/snapshots"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboard-templates"): (
        dashboard_deps.get_manage_gate,
        DASHBOARD_MANAGE,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:twin3d-ops"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:arrange-nodes"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:clone-nodes"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:mutate-config-rows"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:twin2d-align"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:twin2d-styles"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:twin2d-pipes"): (
        dashboard_deps.get_edit_gate,
        DASHBOARD_EDIT,
    ),
}

FULL_CONTEXT_ROUTES: dict[RouteKey, tuple[object, str]] = {  # 完整上下文端点
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}/nodes"): (
        dashboard_deps.get_edit_context,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboard-nodes/{{node_id}}/bindings"): (
        dashboard_deps.get_edit_context,
        DASHBOARD_EDIT,
    ),
    (
        "POST",
        f"{API_PREFIX}/dashboards/{{dashboard_id}}/snapshots/{{snapshot_id}}:restore",
    ): (dashboard_deps.get_edit_context, DASHBOARD_EDIT),
    ("POST", f"{API_PREFIX}/dashboard-templates/{{template_id}}:instantiate"): (
        dashboard_deps.get_manage_context,
        DASHBOARD_MANAGE,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:apply-bindings"): (
        dashboard_deps.get_edit_context,
        DASHBOARD_EDIT,
    ),
    ("POST", f"{API_PREFIX}/dashboards/{{dashboard_id}}:duplicate"): (
        dashboard_deps.get_manage_context,
        DASHBOARD_MANAGE,
    ),
    ("POST", f"{API_PREFIX}/dashboards:import"): (
        dashboard_deps.get_manage_context,
        DASHBOARD_MANAGE,
    ),
}


class _CapturingGate:
    """记录 run_once 调用并透传执行延迟动作的轻量测试门控。"""

    def __init__(self, user_id: uuid.UUID) -> None:
        """初始化门控并设置调用者标识。Args: user_id。"""
        self.caller = SimpleNamespace(user_id=user_id)
        self.endpoints: list[str] = []

    async def run_once(
        self,
        *,
        endpoint: str,
        model: type[BaseModel],
        action: Callable[[], Awaitable[Any]],
    ) -> Any:
        """记录幂等端点名并执行传入异步动作。Args: endpoint, model, action。"""
        del model
        self.endpoints.append(endpoint)
        return await action()


def _route_inspect(
    app: FastAPI,
) -> tuple[
    dict[RouteKey, set[object]],
    dict[RouteKey, frozenset[str]],
    dict[str, Any],
]:
    """收集应用内全部路由的依赖树、权限码与 OpenAPI 文档。Args: app。"""
    dep_map: dict[RouteKey, set[object]] = {}
    perm_map: dict[RouteKey, frozenset[str]] = {}
    stack: list[Any] = list(app.routes)
    while stack:
        item = stack.pop()
        if isinstance(item, APIRoute):
            calls: set[object] = set()
            codes: set[str] = set()
            pending = list(item.dependant.dependencies)
            while pending:
                dep = pending.pop()
                calls.add(dep.call)
                declared = getattr(dep.call, REQUIRED_CODES_ATTR, None)
                if declared is not None:
                    codes |= set(declared)
                pending.extend(dep.dependencies)
            for method in item.methods or set():
                dep_map[(method, item.path)] = calls
                perm_map[(method, item.path)] = frozenset(codes)
        for attribute in ("routes", "original_router"):
            nested = getattr(item, attribute, None)
            if nested is not None:
                stack.extend(nested if isinstance(nested, list) else [nested])
    return dep_map, perm_map, app.openapi()


def _header_names(schema: dict[str, Any], path: str, method: str) -> set[str]:
    """提取指定 OpenAPI 路由的请求头参数名集合。Args: schema, path, method。"""
    operation = schema["paths"][path][method.lower()]
    return {
        param["name"]
        for param in operation.get("parameters", [])
        if param.get("in") == "header"
    }


def _make_caller(code: str) -> CallerContext:
    """构造具备单个权限码的调用者上下文。Args: code。"""
    return CallerContext(
        user_id=uuid.uuid4(),
        username="tester",
        role="editor",
        permissions=frozenset({code}),
    )


def test_dashboard_dep_factories_are_orthogonal() -> None:
    """验证写门控、校验上下文与组合写上下文三类依赖工厂互不耦合。"""
    idempotency = object()
    module_catalog = object()
    points = object()
    container = cast(
        Container,
        SimpleNamespace(
            idempotency=idempotency,
            module_catalog=module_catalog,
            points=points,
        ),
    )
    session = cast(AsyncSession, object())
    editor = _make_caller(DASHBOARD_EDIT)
    manager = _make_caller(DASHBOARD_MANAGE)

    edit_gate = dashboard_deps.get_edit_gate(
        container, editor, "k-edit", session
    )
    assert type(edit_gate) is WriteGate
    assert edit_gate.idempotency is idempotency
    assert edit_gate.idempotency_key == "k-edit"
    assert edit_gate.caller is editor
    assert edit_gate.receipt_session is session

    manage_gate = dashboard_deps.get_manage_gate(
        container, manager, "k-manage", session
    )
    assert type(manage_gate) is WriteGate
    assert manage_gate.caller is manager
    assert manage_gate.idempotency_key == "k-manage"

    validation = dashboard_deps.get_validation_context(container)
    assert validation.catalog is module_catalog
    assert validation.points is points

    edit_ctx = dashboard_deps.get_edit_context(edit_gate, validation)
    assert isinstance(edit_ctx, dashboard_deps.WriteContext)
    assert edit_ctx.caller is editor
    assert edit_ctx.validation is validation
    assert edit_ctx.receipt_session is session

    manage_ctx = dashboard_deps.get_manage_context(manage_gate, validation)
    assert isinstance(manage_ctx, dashboard_deps.WriteContext)
    assert manage_ctx.caller is manager
    assert manage_ctx.validation is validation
    assert manage_ctx.receipt_session is session


def test_dashboard_routes_dependency_and_openapi_idempotency_boundaries() -> (
    None
):
    """验证大屏 34 条写路由的依赖分层、权限守卫与 OpenAPI 幂等头边界。"""
    app = FastAPI()
    for router in DASHBOARD_ROUTERS:
        app.include_router(router)
    dep_map, perm_map, schema = _route_inspect(app)

    assert len(CATEGORY_A_ROUTES) == 9
    assert len(CATEGORY_B_ROUTES) == 4
    assert len(GATE_ONLY_ROUTES) == 14
    assert len(FULL_CONTEXT_ROUTES) == 7

    for (method, path), expected_perm in CATEGORY_A_ROUTES.items():
        deps = dep_map[(method, path)]
        assert platform_deps.get_idempotency_key not in deps
        assert dashboard_deps.get_validation_context not in deps
        assert dashboard_deps.get_edit_gate not in deps
        assert dashboard_deps.get_manage_gate not in deps
        assert dashboard_deps.get_edit_context not in deps
        assert dashboard_deps.get_manage_context not in deps
        assert perm_map[(method, path)] == frozenset({expected_perm})
        assert "idempotency-key" not in _header_names(schema, path, method)

    for (method, path), expected_perm in CATEGORY_B_ROUTES.items():
        deps = dep_map[(method, path)]
        assert dashboard_deps.get_validation_context in deps
        assert platform_deps.get_idempotency_key not in deps
        assert dashboard_deps.get_edit_gate not in deps
        assert dashboard_deps.get_manage_gate not in deps
        assert dashboard_deps.get_edit_context not in deps
        assert dashboard_deps.get_manage_context not in deps
        assert perm_map[(method, path)] == frozenset({expected_perm})
        assert "idempotency-key" not in _header_names(schema, path, method)

    for (method, path), (gate_dep, expected_perm) in GATE_ONLY_ROUTES.items():
        deps = dep_map[(method, path)]
        assert gate_dep in deps
        assert platform_deps.get_idempotency_key in deps
        assert dashboard_deps.get_validation_context not in deps
        assert dashboard_deps.get_edit_context not in deps
        assert dashboard_deps.get_manage_context not in deps
        assert perm_map[(method, path)] == frozenset({expected_perm})
        assert "idempotency-key" in _header_names(schema, path, method)

    for (method, path), (ctx_dep, expected_perm) in FULL_CONTEXT_ROUTES.items():
        deps = dep_map[(method, path)]
        assert ctx_dep in deps
        assert dashboard_deps.get_validation_context in deps
        assert platform_deps.get_idempotency_key in deps
        assert perm_map[(method, path)] == frozenset({expected_perm})
        assert "idempotency-key" in _header_names(schema, path, method)


async def test_twin3d_ops_route_skips_run_once_on_dry_run_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 twin3d-ops 预演模式跳过幂等门控、正式提交经由 run_once 执行。

    Args: monkeypatch。
    """
    calls: list[dict[str, Any]] = []
    sentinel = SimpleNamespace(applied_op_count=1)

    async def _fake_apply(
        session: AsyncSession,
        *,
        dashboard_id: uuid.UUID,
        payload: Twin3dOpsIn,
        caller_id: uuid.UUID | None,
    ) -> Any:
        """记录 apply_twin3d_ops 参数并返回占位结果。

        Args: session, dashboard_id, payload, caller_id。
        """
        calls.append(
            {
                "session": session,
                "dashboard_id": dashboard_id,
                "is_dry_run": payload.is_dry_run,
                "caller_id": caller_id,
            }
        )
        return sentinel

    monkeypatch.setattr(twin3d_service, "apply_twin3d_ops", _fake_apply)

    session = cast(AsyncSession, object())
    dashboard_id = uuid.uuid4()
    node_id = uuid.uuid4()
    user_id = uuid.uuid4()
    gate = _CapturingGate(user_id)
    op = Twin3dOpIn(
        action="patch_singleton", section="roam", payload={"enabled": True}
    )

    dry_payload = Twin3dOpsIn(
        expected_version=1, node_id=node_id, is_dry_run=True, ops=[op]
    )
    dry_res = await dashboard_p2_ops.manage_dashboard_twin3d_ops(
        dashboard_id, dry_payload, session, cast(Any, gate)
    )
    assert dry_res.data is sentinel
    assert dry_res.message == "3D 实体局部操作已完成"
    assert gate.endpoints == []

    commit_payload = Twin3dOpsIn(
        expected_version=1, node_id=node_id, is_dry_run=False, ops=[op]
    )
    commit_res = await dashboard_p2_ops.manage_dashboard_twin3d_ops(
        dashboard_id, commit_payload, session, cast(Any, gate)
    )
    assert commit_res.data is sentinel
    assert gate.endpoints == [f"twin3d_ops:{dashboard_id}:{node_id}"]
    assert len(calls) == 2
    assert [c["is_dry_run"] for c in calls] == [True, False]
    assert all(c["caller_id"] == user_id for c in calls)


async def test_authoring_and_twin2d_routes_pass_catalog_and_gate_cleanly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证双模创作与 2D 路由直接使用容器目录与轻量写门控。

    Args: monkeypatch。
    """
    seen_catalogs: list[object] = []
    catalog_sentinel = object()
    container = cast(
        Container, SimpleNamespace(module_catalog=catalog_sentinel)
    )
    session = cast(AsyncSession, object())
    dashboard_id = uuid.uuid4()
    node_id = uuid.uuid4()
    user_id = uuid.uuid4()
    gate = _CapturingGate(user_id)
    out = SimpleNamespace(ok=True)

    async def _fake_clone(
        _session: AsyncSession, *, catalog: object, **_kwargs: Any
    ) -> Any:
        """记录克隆动作收到的模块目录。Args: _session, catalog, _kwargs。"""
        seen_catalogs.append(catalog)
        return out

    async def _fake_mutate(
        _session: AsyncSession, *, catalog: object, **_kwargs: Any
    ) -> Any:
        """记录配置行变更收到的模块目录。Args: _session, catalog, _kwargs。"""
        seen_catalogs.append(catalog)
        return out

    async def _fake_simple(*_args: Any, **_kwargs: Any) -> Any:
        """返回固定占位响应。Args: _args, _kwargs。"""
        return out

    monkeypatch.setattr(node_clone_service, "clone_nodes", _fake_clone)
    monkeypatch.setattr(config_row_service, "mutate_config_rows", _fake_mutate)
    monkeypatch.setattr(arrange_service, "arrange_nodes", _fake_simple)
    monkeypatch.setattr(
        twin2d_layout_service, "align_twin2d_prims", _fake_simple
    )
    monkeypatch.setattr(
        twin2d_style_service, "manage_twin2d_styles", _fake_simple
    )
    monkeypatch.setattr(
        twin2d_pipe_service, "manage_twin2d_pipes", _fake_simple
    )

    clone_dry = cast(CloneNodesIn, SimpleNamespace(is_dry_run=True))
    clone_commit = cast(CloneNodesIn, SimpleNamespace(is_dry_run=False))
    assert (
        await dashboard_authoring_ops.clone_dashboard_nodes(
            dashboard_id, clone_dry, session, container, cast(Any, gate)
        )
    ).data is out
    assert (
        await dashboard_authoring_ops.clone_dashboard_nodes(
            dashboard_id, clone_commit, session, container, cast(Any, gate)
        )
    ).data is out

    mut_dry = cast(MutateConfigRowsIn, SimpleNamespace(is_dry_run=True))
    mut_commit = cast(MutateConfigRowsIn, SimpleNamespace(is_dry_run=False))
    assert (
        await dashboard_authoring_ops.mutate_dashboard_config_rows(
            dashboard_id, mut_dry, session, container, cast(Any, gate)
        )
    ).data is out
    assert (
        await dashboard_authoring_ops.mutate_dashboard_config_rows(
            dashboard_id, mut_commit, session, container, cast(Any, gate)
        )
    ).data is out

    assert seen_catalogs == [catalog_sentinel] * 4

    arr_commit = cast(ArrangeNodesIn, SimpleNamespace(is_dry_run=False))
    await dashboard_authoring_ops.arrange_dashboard_nodes(
        dashboard_id, arr_commit, session, cast(Any, gate)
    )
    align_commit = cast(Twin2dAlignIn, SimpleNamespace(is_dry_run=False))
    await dashboard_twin2d_ops.align_dashboard_twin2d_prims(
        dashboard_id, align_commit, session, cast(Any, gate)
    )
    style_commit = cast(
        Twin2dStyleManageIn, SimpleNamespace(action="clone", is_dry_run=False)
    )
    await dashboard_twin2d_ops.manage_dashboard_twin2d_styles(
        dashboard_id, style_commit, session, cast(Any, gate)
    )
    pipe_commit = cast(
        Twin2dPipeIn,
        SimpleNamespace(node_id=node_id, action="reroute", is_dry_run=False),
    )
    await dashboard_twin2d_ops.manage_dashboard_twin2d_pipes(
        dashboard_id, pipe_commit, session, cast(Any, gate)
    )
    assert gate.endpoints == [
        f"clone_dashboard_nodes:{dashboard_id}",
        f"mutate_dashboard_config_rows:{dashboard_id}",
        f"arrange_dashboard_nodes:{dashboard_id}",
        f"align_twin2d_prims:{dashboard_id}",
        f"manage_twin2d_styles:{dashboard_id}",
        f"manage_twin2d_pipes:{dashboard_id}",
    ]


async def test_category_a_b_c_routes_forward_auth_validation_and_gate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 Category A/B/C 路由正确透传校验上下文与轻量写门控。

    Args: monkeypatch。
    """
    session = cast(AsyncSession, object())
    editor = _make_caller(DASHBOARD_EDIT)
    manager = _make_caller(DASHBOARD_MANAGE)
    validation = cast(ValidationContext, object())
    gate = _CapturingGate(editor.user_id)
    target_id = uuid.uuid4()
    other_id = uuid.uuid4()
    out = SimpleNamespace(id=target_id)
    received_contexts: list[object] = []

    async def _ret_out(*_args: Any, **kwargs: Any) -> Any:
        """记录透传的校验上下文并返回占位结果。Args: _args, kwargs。"""
        if "context" in kwargs:
            received_contexts.append(kwargs["context"])
        return out

    async def _ret_none(*_args: Any, **kwargs: Any) -> None:
        """记录透传的校验上下文并完成无返回操作。Args: _args, kwargs。"""
        if "context" in kwargs:
            received_contexts.append(kwargs["context"])

    monkeypatch.setattr(dashboard_service, "create_dashboard", _ret_out)
    monkeypatch.setattr(dashboard_service, "update_dashboard", _ret_out)
    monkeypatch.setattr(dashboard_service, "delete_dashboard", _ret_none)
    monkeypatch.setattr(layout_service, "replace_layout", _ret_out)
    monkeypatch.setattr(project_service, "create_project", _ret_out)
    monkeypatch.setattr(project_service, "update_project", _ret_out)
    monkeypatch.setattr(project_service, "delete_project", _ret_none)
    monkeypatch.setattr(theme_service, "update_theme", _ret_out)
    monkeypatch.setattr(theme_service, "delete_theme", _ret_none)
    monkeypatch.setattr(node_service, "update_node", _ret_out)
    monkeypatch.setattr(node_service, "delete_node", _ret_none)
    monkeypatch.setattr(binding_service, "update_binding", _ret_out)
    monkeypatch.setattr(binding_service, "delete_binding", _ret_none)
    monkeypatch.setattr(snapshot_service, "create_manual_snapshot", _ret_out)
    monkeypatch.setattr(template_service, "create_template", _ret_out)
    monkeypatch.setattr(template_service, "delete_template", _ret_none)
    monkeypatch.setattr(thumbnail_service, "put_thumbnail", _ret_out)

    response = Response()
    assert (
        await dashboards.create_dashboard(
            cast(Any, object()), session, response, cast(Any, gate)
        )
    ).data is out
    assert (
        await dashboards.update_dashboard(
            target_id, cast(Any, object()), session, editor
        )
    ).data is out
    assert (
        await dashboards.delete_dashboard(target_id, session, manager)
    ).status_code == 204
    assert (
        await dashboards.replace_layout(
            target_id, cast(Any, object()), session, validation, editor
        )
    ).data is out

    assert (
        await dashboard_projects.create_project(
            cast(Any, object()), session, Response(), cast(Any, gate)
        )
    ).data is out
    assert (
        await dashboard_projects.update_project(
            target_id, cast(Any, object()), session, manager
        )
    ).data is out
    assert (
        await dashboard_projects.delete_project(target_id, session, manager)
    ).status_code == 204

    assert (
        await project_themes.update_theme(
            target_id, other_id, cast(Any, object()), session, editor
        )
    ).data is out
    assert (
        await project_themes.delete_theme(target_id, other_id, session, editor)
    ).status_code == 204

    assert (
        await dashboard_nodes.update_node(
            target_id, cast(Any, object()), session, validation, editor
        )
    ).data is out
    assert (
        await dashboard_nodes.delete_node(target_id, session, editor)
    ).status_code == 204

    assert (
        await dashboard_bindings.update_binding(
            target_id, cast(Any, object()), session, validation, editor
        )
    ).data is out
    assert (
        await dashboard_bindings.delete_binding(
            target_id, session, validation, editor
        )
    ).status_code == 204

    assert (
        await dashboard_snapshots.create_dashboard_snapshot(
            target_id, cast(Any, object()), session, cast(Any, gate)
        )
    ).data is out
    assert (
        await dashboard_templates.create_template(
            cast(Any, object()), session, Response(), cast(Any, gate)
        )
    ).data is out
    assert (
        await dashboard_templates.delete_template(target_id, session, manager)
    ).status_code == 204
    assert (
        await dashboard_thumbnails.replace_thumbnail(
            target_id, cast(Any, object()), session, editor
        )
    ).data is out

    assert received_contexts == [validation] * 4
    assert gate.endpoints == [
        "create_dashboard",
        "create_dashboard_project",
        f"create_dashboard_snapshot:{target_id}",
        "create_dashboard_template",
    ]
