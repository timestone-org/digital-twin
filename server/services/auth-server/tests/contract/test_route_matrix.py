"""验证边缘规则与端点声明的权限要求保持一致的契约。"""

import re
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute

from auth_server.apps.auth.api import ROUTERS
from auth_server.apps.auth.deps import (
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
)
from auth_server.apps.auth.services.matching import decide, find_rule
from auth_server.settings import API_PREFIX, INTERNAL_PREFIX
from contract.rule_views import catalog_rule_views

SAMPLE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 示例资源标识
_PARAM = re.compile(r"\{[^}]+\}")  # 路径占位符正则


def build_app() -> FastAPI:
    """构建并挂载全部认证路由的测试应用。"""
    app = FastAPI()
    for router in ROUTERS:
        app.include_router(router)
    return app


def iter_routes(app: FastAPI) -> Iterator[APIRoute]:
    """遍历应用中的全部 API 路由对象。

    Args: app。
    """
    stack: list[Any] = list(app.routes)
    while stack:
        item = stack.pop()
        if isinstance(item, APIRoute):
            yield item
        for attribute in ("routes", "original_router"):
            nested = getattr(item, attribute, None)
            if nested is None:
                continue
            stack.extend(nested if isinstance(nested, list) else [nested])


def gate_two_requirement(route: APIRoute) -> tuple[frozenset[str], str]:
    """提取端点依赖上声明的权限码集合与判定模式。

    Args: route。
    """
    codes: set[str] = set()
    mode = "all"
    pending = list(route.dependant.dependencies)
    while pending:
        dependency = pending.pop()
        declared = getattr(dependency.call, REQUIRED_CODES_ATTR, None)
        if declared is not None:
            codes |= set(declared)
            mode = getattr(dependency.call, REQUIRED_MODE_ATTR, "all")
        pending.extend(dependency.dependencies)
    return frozenset(codes), mode


def public_routes() -> list[tuple[str, str]]:
    """收集应用下所有非内部公开接口的路径与方法列表。"""
    app = build_app()
    result: list[tuple[str, str]] = []
    for route in iter_routes(app):
        if not route.path.startswith(API_PREFIX):
            continue
        if route.path.startswith(INTERNAL_PREFIX):
            continue
        for method in sorted(route.methods or set()):
            if method in {"HEAD", "OPTIONS"}:
                continue
            result.append((route.path, method))
    return result


ROUTE_CASES = public_routes()  # 待校验的公开路由列表


def test_the_route_table_was_actually_scanned() -> None:
    """验证测试成功扫描到了非空的公开路由列表。"""
    assert len(ROUTE_CASES) > 0


def test_every_public_route_has_a_seeded_rule() -> None:
    """验证所有公开路由均存在对应的预设边缘规则。"""
    rules = catalog_rule_views()
    missing = [
        f"{method} {path}"
        for path, method in ROUTE_CASES
        if find_rule(rules, path=_PARAM.sub(SAMPLE_ID, path), method=method)
        is None
    ]
    assert missing == []


@pytest.mark.parametrize(
    ("path", "method"),
    ROUTE_CASES,
    ids=[f"{method} {path}" for path, method in ROUTE_CASES],
)
def test_gate_one_and_gate_two_require_the_same_codes(
    path: str, method: str
) -> None:
    """验证边缘规则与端点声明的权限码和判定模式一致。

    Args: path, method。
    """
    route = next(
        item
        for item in iter_routes(build_app())
        if item.path == path and method in (item.methods or set())
    )
    endpoint_codes, endpoint_mode = gate_two_requirement(route)
    matched = find_rule(
        catalog_rule_views(), path=_PARAM.sub(SAMPLE_ID, path), method=method
    )
    assert matched is not None
    assert matched.permission_codes == endpoint_codes
    if endpoint_codes:
        assert matched.match_mode == endpoint_mode


def test_internal_routes_have_no_seeded_rule() -> None:
    """验证内部路由不在边缘规则目录中。"""
    rules = catalog_rule_views()
    assert (
        find_rule(rules, path=f"{INTERNAL_PREFIX}/verify", method="GET") is None
    )


@pytest.mark.parametrize(
    ("codes", "is_allowed"),
    [
        ({"user:manage"}, False),
        ({"user:grant"}, False),
        ({"user:manage", "user:grant"}, True),
    ],
)
def test_user_creation_also_requires_initial_role_grant(
    codes: set[str], is_allowed: bool
) -> None:
    """验证创建用户端点同时要求用户管理与授权权限。

    Args: codes, is_allowed。
    """
    verdict = decide(
        catalog_rule_views(),
        path=f"{API_PREFIX}/users",
        method="POST",
        held_codes=frozenset(codes),
    )
    assert verdict.is_allowed is is_allowed


@pytest.mark.parametrize(
    ("path", "codes", "is_allowed"),
    [
        ("/roles", {"role:manage"}, True),
        (f"/roles/{SAMPLE_ID}", {"role:manage"}, True),
        ("/users", {"role:manage"}, False),
        ("/permissions", {"route_rule:manage"}, True),
        ("/permissions", {"route_rule:view"}, False),
    ],
)
def test_admin_workflows_can_read_only_their_required_catalogs(
    path: str, codes: set[str], is_allowed: bool
) -> None:
    """验证管理工作流仅允许访问对应权限范围内的目录接口。

    Args: path, codes, is_allowed。
    """
    verdict = decide(
        catalog_rule_views(),
        path=f"{API_PREFIX}{path}",
        method="GET",
        held_codes=frozenset(codes),
    )
    assert verdict.is_allowed is is_allowed
