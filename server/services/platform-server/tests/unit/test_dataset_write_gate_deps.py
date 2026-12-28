"""验证台账非幂等写路由移除 WriteGate 依赖并保留权限边界的契约。"""

from typing import Any

from fastapi import FastAPI
from fastapi.routing import APIRoute

from platform_server import deps as platform_deps
from platform_server.apps.dataset import deps as dataset_deps
from platform_server.apps.dataset.api import (
    dataset_backfill,
    dataset_columns,
    dataset_formulas,
    dataset_recompute,
    dataset_tables,
)
from platform_server.apps.dataset.catalog import (
    DATASET_BACKFILL,
    DATASET_MANAGE,
    FORMULA_MANAGE,
)
from platform_server.deps import REQUIRED_CODES_ATTR
from platform_server.settings import API_PREFIX


def _route_inspect(
    app: FastAPI,
) -> tuple[
    dict[tuple[str, str], set[object]],
    dict[tuple[str, str], frozenset[str]],
    dict[str, Any],
]:
    """提取应用路由的依赖函数集、闸 2 权限码与 OpenAPI 文档。

    Args: app。
    """
    dep_map: dict[tuple[str, str], set[object]] = {}
    perm_map: dict[tuple[str, str], frozenset[str]] = {}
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
    """提取指定 OpenAPI 路由的请求头参数名集合。

    Args: schema, path, method。
    """
    operation = schema["paths"][path][method.lower()]
    return {
        param["name"]
        for param in operation.get("parameters", [])
        if param.get("in") == "header"
    }


def test_dataset_non_idempotent_routes_drop_write_gate_and_keep_perms() -> None:
    """验证 9 条非幂等写路由移除 WriteGate 并保留权限，5 条幂等 POST 保留。"""
    assert callable(dataset_deps.get_manage_context)
    assert callable(dataset_deps.get_formula_context)
    assert callable(dataset_deps.get_backfill_gate)

    app = FastAPI()
    for router in (
        dataset_tables.router,
        dataset_columns.router,
        dataset_formulas.router,
        dataset_backfill.router,
        dataset_recompute.router,
    ):
        app.include_router(router)
    dep_map, perm_map, schema = _route_inspect(app)

    non_idempotent_routes = {
        ("PATCH", f"{API_PREFIX}/dataset-tables/{{table_id}}"): DATASET_MANAGE,
        ("DELETE", f"{API_PREFIX}/dataset-tables/{{table_id}}"): DATASET_MANAGE,
        (
            "POST",
            f"{API_PREFIX}/dataset-tables/{{table_id}}/columns:reorder",
        ): DATASET_MANAGE,
        (
            "PATCH",
            f"{API_PREFIX}/dataset-tables/{{table_id}}/columns/{{column_id}}",
        ): DATASET_MANAGE,
        (
            "DELETE",
            f"{API_PREFIX}/dataset-tables/{{table_id}}/columns/{{column_id}}",
        ): DATASET_MANAGE,
        ("PATCH", f"{API_PREFIX}/formulas/{{formula_id}}"): FORMULA_MANAGE,
        (
            "POST",
            f"{API_PREFIX}/formulas/{{formula_id}}:restore",
        ): FORMULA_MANAGE,
        ("DELETE", f"{API_PREFIX}/formulas/{{formula_id}}"): FORMULA_MANAGE,
        (
            "DELETE",
            f"{API_PREFIX}/dataset-tables/{{table_id}}/backfill",
        ): DATASET_BACKFILL,
    }
    for (method, path), expected_perm in non_idempotent_routes.items():
        deps = dep_map[(method, path)]
        assert platform_deps.get_idempotency_key not in deps
        assert dataset_deps.get_manage_context not in deps
        assert dataset_deps.get_formula_context not in deps
        assert dataset_deps.get_backfill_gate not in deps
        assert perm_map[(method, path)] == frozenset({expected_perm})
        assert "idempotency-key" not in _header_names(schema, path, method)

    idempotent_routes = {
        ("POST", f"{API_PREFIX}/dataset-tables"): (
            dataset_deps.get_manage_context,
            DATASET_MANAGE,
        ),
        ("POST", f"{API_PREFIX}/dataset-tables/{{table_id}}/columns"): (
            dataset_deps.get_manage_context,
            DATASET_MANAGE,
        ),
        ("POST", f"{API_PREFIX}/formulas"): (
            dataset_deps.get_formula_context,
            FORMULA_MANAGE,
        ),
        ("POST", f"{API_PREFIX}/dataset-tables/{{table_id}}/backfill"): (
            dataset_deps.get_backfill_gate,
            DATASET_BACKFILL,
        ),
        ("POST", f"{API_PREFIX}/dataset-tables/{{table_id}}:recompute"): (
            dataset_deps.get_backfill_gate,
            DATASET_BACKFILL,
        ),
    }
    for (method, path), (factory, expected_perm) in idempotent_routes.items():
        deps = dep_map[(method, path)]
        assert factory in deps
        assert platform_deps.get_idempotency_key in deps
        assert perm_map[(method, path)] == frozenset({expected_perm})
        assert "idempotency-key" in _header_names(schema, path, method)
