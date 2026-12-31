"""验证运行参数各域路由清单与权限码声明契约。"""

import asyncio
from typing import Any

import pytest
from fastapi.routing import APIRoute
from pydantic import SecretStr
from starlette.routing import Match

from platform_server.app import build_app
from platform_server.apps.collect.catalog import (
    COLLECT_MANAGE,
    COLLECT_VIEW,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)
from platform_server.apps.dataset.catalog import (
    DATASET_MANAGE,
    DATASET_VIEW,
)
from platform_server.apps.runtime_params.api import ROUTERS
from platform_server.deps import (
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
    get_session,
    get_settings,
)
from platform_server.settings import API_PREFIX, Settings

RUNTIME_PARAMS = f"{API_PREFIX}/runtime-params"  # 默认运行参数路由前缀
SECTION = f"{RUNTIME_PARAMS}/{{section}}"  # 运行参数分组路径模板

EXPECTED: dict[tuple[str, str], frozenset[str]] = {  # 各路由预期权限映射
    (RUNTIME_PARAMS, "GET"): frozenset({DASHBOARD_VIEW}),
    (SECTION, "PUT"): frozenset({DASHBOARD_EDIT}),
    (f"{SECTION}:reset", "POST"): frozenset({DASHBOARD_EDIT}),
}
EXPECTED_TAGS: dict[str, str] = {  # 各运行参数路由前缀对应的文档标签映射
    "runtime-params": "runtime-param",
    "collect-runtime-params": "collect-source",
    "dataset-tables/runtime-params": "dataset-table",
    "report-schedules/runtime-params": "runtime-param",
    "modeling-runtime-params": "runtime-param",
    "ac-runtime-params": "runtime-param",
    "collect-live-runtime-params": "runtime-param",
}


for prefix, (read_code, write_code) in {
    "collect-runtime-params": (COLLECT_VIEW, COLLECT_MANAGE),
    "dataset-tables/runtime-params": (DATASET_VIEW, DATASET_MANAGE),
    "report-schedules/runtime-params": ("report:view", "report:schedule"),
    "modeling-runtime-params": ("modeling:view", "modeling:manage"),
    "ac-runtime-params": ("ac:view", "ac:manage"),
    "collect-live-runtime-params": ("collect:view", "collect:manage"),
}.items():
    root = f"{API_PREFIX}/{prefix}"
    EXPECTED[root, "GET"] = frozenset({read_code})
    EXPECTED[root + "/{section}", "PUT"] = frozenset({write_code})
    EXPECTED[root + "/{section}:reset", "POST"] = frozenset({write_code})


def routes() -> list[APIRoute]:
    """收集运行参数模块登记的全部路由。"""
    return [
        route
        for router in ROUTERS
        for route in router.routes
        if isinstance(route, APIRoute)
    ]


def route_cases() -> list[tuple[str, str]]:
    """收集运行参数路由的全部路径与方法组合。"""
    return [
        (route.path, method)
        for route in routes()
        for method in sorted(route.methods or set())
        if method not in {"HEAD", "OPTIONS"}
    ]


def gate_two_requirement(route: APIRoute) -> tuple[frozenset[str], str]:
    """读取路由声明的权限码集合与判定模式。Args: route。"""
    codes: set[str] = set()
    mode = "all"
    pending: list[Any] = list(route.dependant.dependencies)
    while pending:
        dependency = pending.pop()
        declared = getattr(dependency.call, REQUIRED_CODES_ATTR, None)
        if declared is not None:
            codes |= set(declared)
            mode = getattr(dependency.call, REQUIRED_MODE_ATTR, "all")
        pending.extend(dependency.dependencies)
    return frozenset(codes), mode


CASES = route_cases()  # 扫描得到的运行参数路由用例集合


def test_the_route_table_was_actually_scanned() -> None:
    """验证扫描到的运行参数路由数量与预期一致。"""
    assert len(CASES) == len(EXPECTED)


def test_the_registered_routes_are_exactly_the_contracted_ones() -> None:
    """验证已注册运行参数路由与契约清单完全一致。"""
    assert sorted(CASES) == sorted(EXPECTED)


def test_every_route_lives_under_the_service_prefix() -> None:
    """验证所有运行参数路由均挂载在服务统一前缀下。"""
    stray = [path for path, _ in CASES if not path.startswith(API_PREFIX)]
    assert stray == []


@pytest.mark.parametrize(
    ("path", "method"),
    CASES,
    ids=[f"{method} {path}" for path, method in CASES],
)
def test_gate_two_requires_the_code_gate_one_requires(
    path: str, method: str
) -> None:
    """验证各运行参数路由声明的权限码与预期口径一致。Args: path, method。"""
    route = next(
        item
        for item in routes()
        if item.path == path and method in (item.methods or set())
    )
    codes, mode = gate_two_requirement(route)
    assert (codes, mode) == (EXPECTED[path, method], "all")


def test_the_action_endpoint_answers_only_post() -> None:
    """验证运行参数重置动作端点仅允许 POST 方法。"""
    actions = {method for path, method in CASES if path.endswith(":reset")}
    assert actions == {"POST"}


def test_every_route_keeps_its_expected_tag_and_shared_dependencies() -> None:
    """验证全部运行参数路由保持既有文档标签并统一复用服务级依赖。"""
    sessions: set[object] = set()
    settings_deps: set[object] = set()
    for route in routes():
        matched_tag = next(
            tag
            for prefix, tag in EXPECTED_TAGS.items()
            if route.path.startswith(f"{API_PREFIX}/{prefix}")
        )
        assert route.tags == [matched_tag]
        header_names = {
            param.alias.lower() for param in route.dependant.header_params
        }
        assert "idempotency-key" not in header_names
        pending: list[Any] = list(route.dependant.dependencies)
        while pending:
            dependency = pending.pop()
            if getattr(dependency.call, "__name__", "") == "get_session":
                sessions.add(dependency.call)
            if getattr(dependency.call, "__name__", "") == "get_settings":
                settings_deps.add(dependency.call)
            pending.extend(dependency.dependencies)
    assert sessions == {get_session}
    assert settings_deps == {get_settings}


_PLACEHOLDER = "route-check"  # 路由装配测试占位配置值
_PLACEHOLDER_SECRET = SecretStr("x" * 32)  # 路由装配测试占位密钥
_SAMPLE_UUID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 参数化路由校验用标识


def _route_test_settings() -> Settings:
    """构造用于整应用路由解析校验的占位配置对象。"""
    return Settings(
        db_host=_PLACEHOLDER,
        db_user=_PLACEHOLDER,
        db_password=SecretStr(_PLACEHOLDER),
        db_name=_PLACEHOLDER,
        sqlserver_host=_PLACEHOLDER,
        sqlserver_user=_PLACEHOLDER,
        sqlserver_password=SecretStr(_PLACEHOLDER),
        sqlserver_database=_PLACEHOLDER,
        redis_host=_PLACEHOLDER,
        edge_signing_secret=_PLACEHOLDER_SECRET,
        edge_service_key=_PLACEHOLDER_SECRET,
        collect_credential_secret=_PLACEHOLDER_SECRET,
        objectstore_endpoint="http://route-check:9000",
        objectstore_bucket=_PLACEHOLDER,
        objectstore_access_key=SecretStr(_PLACEHOLDER),
        objectstore_secret_key=_PLACEHOLDER_SECRET,
    )


def _first_matched_path(
    app_routes: list[Any], *, method: str, path: str
) -> str | None:
    """按注册顺序返回首个完整匹配指定方法与路径的路由模板。

    Args: app_routes, method, path。
    """
    scope = {"type": "http", "method": method, "path": path}
    for route in app_routes:
        if isinstance(route, APIRoute):
            match, _ = route.matches(scope)
            if match == Match.FULL:
                return route.path
            continue
        original = getattr(route, "original_router", None)
        nested = getattr(original, "routes", None) or getattr(
            route, "routes", None
        )
        if nested:
            matched = _first_matched_path(
                list(nested), method=method, path=path
            )
            if matched is not None:
                return matched
    return None


def test_mounted_app_resolves_runtime_params_before_parameterized_routes() -> (
    None
):
    """验证完整应用挂载后所有运行参数路由均不被参数化资源路径遮蔽。"""
    app = build_app(_route_test_settings())
    try:
        for path, method in CASES:
            concrete = path.replace("{section}", "sample")
            matched = _first_matched_path(
                app.routes, method=method, path=concrete
            )
            assert (
                matched == path
            ), f"{method} {concrete} 被路由 {matched!r} 遮蔽，预期 {path!r}"
        assert (
            _first_matched_path(
                app.routes,
                method="GET",
                path=f"{API_PREFIX}/dataset-tables/{_SAMPLE_UUID}",
            )
            == f"{API_PREFIX}/dataset-tables/{{table_id}}"
        )
        assert (
            _first_matched_path(
                app.routes,
                method="PUT",
                path=f"{API_PREFIX}/report-schedules/{_SAMPLE_UUID}",
            )
            == f"{API_PREFIX}/report-schedules/{{schedule_id}}"
        )
    finally:
        asyncio.run(app.state.mcp_http_client.aclose())
        asyncio.run(app.state.container.close())
