"""验证模型供应商路由的权限声明矩阵与转发契约一致性。"""

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute

from ai_server.apps.llm_providers.api import ROUTERS
from ai_server.apps.llm_providers.catalog import LLM_MANAGE, LLM_VIEW
from ai_server.apps.llm_providers.deps import require_service_key
from ai_server.catalog_deps import REQUIRED_CODES_ATTR
from ai_server.catalog_settings import API_PREFIX, INTERNAL_PREFIX

PUBLIC_ROUTE_COUNT = 15  # 公开路由数量


def _routes() -> list[APIRoute]:
    """收集模型供应商模块注册的全部路由。"""
    app = FastAPI()
    for router in ROUTERS:
        app.include_router(router)
    found: list[APIRoute] = []
    stack: list[Any] = list(app.routes)
    while stack:
        item = stack.pop()
        if isinstance(item, APIRoute):
            found.append(item)
        for attribute in ("routes", "original_router"):
            nested = getattr(item, attribute, None)
            if nested is None:
                continue
            stack.extend(nested if isinstance(nested, list) else [nested])
    return found


def _codes_of(route: APIRoute) -> frozenset[str]:
    """提取路由依赖树中声明的权限码集合。

    Args: route。
    """
    codes: set[str] = set()
    for dependency in route.dependant.dependencies:
        declared = getattr(dependency.call, REQUIRED_CODES_ATTR, None)
        if declared:
            codes.update(declared)
        for inner in dependency.dependencies:
            declared = getattr(inner.call, REQUIRED_CODES_ATTR, None)
            if declared:
                codes.update(declared)
    return frozenset(codes)


def _public() -> list[tuple[str, str, frozenset[str]]]:
    """返回全部公开路由的路径、方法与权限码列表。"""
    return [
        (route.path, method, _codes_of(route))
        for route in _routes()
        if route.path.startswith(API_PREFIX)
        for method in route.methods
    ]


def test_the_public_face_has_the_documented_number_of_routes() -> None:
    """验证公开路由总数与约定数量一致。"""
    assert len(_public()) == PUBLIC_ROUTE_COUNT


@pytest.mark.parametrize(("path", "method", "codes"), _public())
def test_each_public_route_matches_gate_one(
    path: str, method: str, codes: frozenset[str]
) -> None:
    """验证每条公开路由的权限码符合网关口径。

    Args: path, method, codes。
    """
    expected = (
        frozenset({LLM_VIEW}) if method == "GET" else frozenset({LLM_MANAGE})
    )
    assert codes == expected, f"{method} {path} 声明的是 {sorted(codes)}"


def test_the_internal_face_is_guarded_by_the_service_key_only() -> None:
    """验证内部路由仅校验服务密钥且不暴露于开放接口文档。"""
    internal = [
        route for route in _routes() if route.path.startswith(INTERNAL_PREFIX)
    ]
    assert sorted(route.path for route in internal) == sorted(
        (
            f"{INTERNAL_PREFIX}/llm-catalog",
            f"{INTERNAL_PREFIX}/llm-credentials/{{provider_id}}:token",
        )
    )
    for route in internal:
        assert _codes_of(route) == frozenset()
        guards = [
            dependency.call for dependency in route.dependant.dependencies
        ]
        assert require_service_key in guards
        assert route.include_in_schema is False


def test_forwarded_contract_matches_the_serving_application() -> None:
    """验证平台转发契约文件与当前应用 OpenAPI 定义一致。"""
    target = (
        Path(__file__).resolve().parents[4]
        / "platform-server/src/platform_server/apps/ai_gateway/management.json"
    )
    app = FastAPI()
    for router in ROUTERS:
        app.include_router(router)
    schema = app.openapi()
    assert json.loads(target.read_bytes()) == {
        "paths": schema["paths"],
        "components": schema["components"],
    }
