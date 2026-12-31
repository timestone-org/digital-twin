"""验证 opcua-server 路由权限、枚举字面量及 OpenAPI 契约一致性。"""

import json
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute

from opcua_server.apps.instance.api import ROUTERS
from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_OPERATE,
    PERM_VIEW,
    REQUIRED_CODES_ATTR,
    require_service_key,
)
from opcua_server.apps.instance.models.instance import (
    DESIRED_STATES,
    SECURITY_POLICIES,
)
from opcua_server.apps.instance.models.node import (
    DATA_TYPES,
    IDENTIFIER_KINDS,
    NODE_CLASSES,
)
from opcua_server.apps.instance.schemas.instance import SecurityPolicy
from opcua_server.apps.instance.schemas.node import (
    DataType,
    IdentifierKind,
    NodeClass,
)
from opcua_server.settings import API_PREFIX, INTERNAL_PREFIX
from scripts.export_openapi import OUTPUT, build_schema, render

# 免鉴权探针路径
PROBE_PATHS = frozenset({f"{API_PREFIX}/health", f"{API_PREFIX}/ready"})
_PARAM = re.compile(r"\{[^}]+\}")  # 路径参数占位符匹配模式


def _literal_values(annotation: Any) -> tuple[str, ...]:
    """提取字面量类型注解中的全部取值。Args: annotation。"""
    return tuple(str(item) for item in annotation.__args__)


def build_app() -> FastAPI:
    """构建仅挂载业务路由的应用实例。"""
    app = FastAPI()
    for router in ROUTERS:
        app.include_router(router)
    return app


def iter_routes(app: FastAPI) -> Iterator[APIRoute]:
    """遍历应用中的全部路由对象（含子路由）。Args: app。"""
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


def gate_two_codes(route: APIRoute) -> frozenset[str]:
    """获取路由依赖声明的权限码集合。Args: route。"""
    for dependency in route.dependant.dependencies:
        call = dependency.call
        codes = getattr(call, REQUIRED_CODES_ATTR, None)
        if codes is not None:
            return frozenset(codes)
    return frozenset()


ROUTES = sorted(  # 公开业务路由及权限码清单
    (
        (route.path, method, gate_two_codes(route))
        for route in iter_routes(build_app())
        for method in sorted(route.methods or set())
        if route.path not in PROBE_PATHS
        and not route.path.startswith(INTERNAL_PREFIX)
    ),
    key=lambda item: (item[0], item[1]),
)

INTERNAL_ROUTES = sorted(  # 内部接口路由清单
    (route.path, method)
    for route in iter_routes(build_app())
    for method in sorted(route.methods or set())
    if route.path.startswith(INTERNAL_PREFIX)
)


def test_route_table_is_not_empty() -> None:
    """验证公开路由表能够被正确扫描且数量达标。"""
    assert len(ROUTES) >= 20


def test_the_internal_face_was_actually_scanned() -> None:
    """验证内部路由清单能够被完整扫描。"""
    assert len(INTERNAL_ROUTES) == 2


@pytest.mark.parametrize(
    ("path", "method"),
    INTERNAL_ROUTES,
    ids=[f"{method} {path}" for path, method in INTERNAL_ROUTES],
)
def test_every_internal_route_demands_the_service_key(
    path: str, method: str
) -> None:
    """验证所有内部路由均要求服务级密钥鉴权。Args: path, method。"""
    route = next(
        item
        for item in iter_routes(build_app())
        if item.path == path and method in (item.methods or set())
    )
    guards = {dependency.call for dependency in route.dependant.dependencies}
    assert require_service_key in guards


def test_no_internal_route_leaks_into_the_public_face() -> None:
    """验证内部路由不会出现在公开路由表中。"""
    assert [path for path, _, _ in ROUTES if INTERNAL_PREFIX in path] == []


@pytest.mark.parametrize(("path", "method", "codes"), ROUTES)
def test_every_endpoint_declares_a_permission(
    path: str, method: str, codes: frozenset[str]
) -> None:
    """验证每个公开业务端点均声明了合法权限码。Args: path, method, codes。"""
    assert codes, f"{method} {path} 没有声明权限码"
    assert codes <= {PERM_VIEW, PERM_OPERATE, PERM_MANAGE}


@pytest.mark.parametrize(("_path", "method", "codes"), ROUTES)
def test_read_endpoints_do_not_require_write_permissions(
    _path: str, method: str, codes: frozenset[str]
) -> None:
    """验证只读 GET 端点不要求操作写权限。Args: _path, method, codes。"""
    if method != "GET":
        return
    assert PERM_OPERATE not in codes


@pytest.mark.parametrize(("path", "method", "codes"), ROUTES)
def test_mutating_endpoints_require_more_than_view(
    path: str, method: str, codes: frozenset[str]
) -> None:
    """验证状态变更端点不限于只读查看权限。Args: path, method, codes。"""
    if method in {"GET", "HEAD", "OPTIONS"}:
        return
    assert codes != {PERM_VIEW}, f"{method} {path} 只要求了只读权限"


def test_action_endpoints_use_the_colon_form() -> None:
    """验证动作端点统一使用 POST 方法与冒号后缀命名。"""
    actions = [
        (path, method)
        for path, method, _ in ROUTES
        if ":" in path.rsplit("/", 1)[-1]
    ]
    assert actions, "没有找到任何动作端点"
    for path, method in actions:
        assert method == "POST", f"{path} 的动作端点必须是 POST"


def _resource_part(segment: str) -> str:
    """提取路径段中除去动作后缀的资源名部分。Args: segment。"""
    return segment.split(":", 1)[0]


def test_paths_use_kebab_case() -> None:
    """验证业务路径段采用 kebab-case 而不含下划线。"""
    for path, _, _ in ROUTES:
        for segment in path.split("/"):
            resource = _resource_part(segment)
            if not resource or _PARAM.fullmatch(resource):
                continue
            assert "_" not in resource, f"{path} 里的 {resource} 用了下划线"


def test_nesting_never_exceeds_two_levels() -> None:
    """验证资源路径嵌套深度不超过契约上限。"""
    prefix_depth = len(API_PREFIX.strip("/").split("/"))
    for path, _, _ in ROUTES:
        segments = [s for s in path.strip("/").split("/")[prefix_depth:] if s]
        collections = [s for s in segments if not _PARAM.fullmatch(s)]
        assert len(collections) <= 3, f"{path} 嵌套过深"


@pytest.mark.parametrize(
    ("literal", "constants"),
    [
        (SecurityPolicy, SECURITY_POLICIES),
        (NodeClass, NODE_CLASSES),
        (IdentifierKind, IDENTIFIER_KINDS),
        (DataType, DATA_TYPES),
    ],
)
def test_schema_literals_match_model_constants(
    literal: Any, constants: tuple[str, ...]
) -> None:
    """验证接口模式枚举字面量与模型常量一致。Args: literal, constants。"""
    assert _literal_values(literal) == constants


def test_desired_states_are_string_literals() -> None:
    """验证实例期望状态均定义为字符串字面量。"""
    assert all(isinstance(state, str) for state in DESIRED_STATES)


def test_openapi_json_matches_the_code() -> None:
    """验证仓库提交的 OpenAPI 文档与当前代码生成结果一致。"""
    committed = Path(OUTPUT).read_text(encoding="utf-8")
    assert committed == render(build_schema())


def test_openapi_declares_the_envelope() -> None:
    """验证 OpenAPI 响应模式声明了统一信封结构。"""
    schema = build_schema()
    components = json.dumps(schema["components"]["schemas"], sort_keys=True)
    assert "trace_id" in components
