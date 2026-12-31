"""验证 `/api/v1/opcua` 各端点在边缘规则目录中的权限判定契约。"""

import pytest

from auth_server.apps.auth import catalog
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

OPCUA_PREFIX = "/api/v1/opcua"  # OPC UA 接口前缀
# 示例实例路径
INSTANCE = f"{OPCUA_PREFIX}/instances/3fa85f64-5717-4562-b3fc-2c963f66afa6"
# 示例节点路径
NODE = f"{INSTANCE}/nodes/7c9e6679-7425-40de-944b-e07fc1f90ae7"

# 端点与期望权限码映射（空集合表示任意已登录用户放行）
EXPECTED: tuple[tuple[str, str, frozenset[str]], ...] = (
    (f"{OPCUA_PREFIX}/health", "GET", frozenset()),
    (f"{OPCUA_PREFIX}/ready", "GET", frozenset()),
    (f"{OPCUA_PREFIX}/openapi.json", "GET", frozenset()),
    (f"{OPCUA_PREFIX}/instances", "GET", frozenset({catalog.OPCUA_VIEW})),
    (
        f"{OPCUA_PREFIX}/instances/port-pool",
        "GET",
        frozenset({catalog.OPCUA_VIEW}),
    ),
    (INSTANCE, "GET", frozenset({catalog.OPCUA_VIEW})),
    (f"{INSTANCE}/nodes", "GET", frozenset({catalog.OPCUA_VIEW})),
    (f"{NODE}/value", "GET", frozenset({catalog.OPCUA_VIEW})),
    (f"{INSTANCE}/sessions", "GET", frozenset({catalog.OPCUA_VIEW})),
    (
        f"{OPCUA_PREFIX}/instances",
        "POST",
        frozenset({catalog.OPCUA_MANAGE}),
    ),
    (f"{INSTANCE}/nodes", "POST", frozenset({catalog.OPCUA_MANAGE})),
    (INSTANCE, "PUT", frozenset({catalog.OPCUA_MANAGE})),
    (NODE, "PUT", frozenset({catalog.OPCUA_MANAGE})),
    (INSTANCE, "DELETE", frozenset({catalog.OPCUA_MANAGE})),
    (NODE, "DELETE", frozenset({catalog.OPCUA_MANAGE})),
    (f"{INSTANCE}:start", "POST", frozenset({catalog.OPCUA_OPERATE})),
    (f"{INSTANCE}:stop", "POST", frozenset({catalog.OPCUA_OPERATE})),
    (f"{INSTANCE}:restart", "POST", frozenset({catalog.OPCUA_OPERATE})),
    (f"{NODE}:write", "POST", frozenset({catalog.OPCUA_OPERATE})),
    (f"{INSTANCE}/credentials", "GET", frozenset({catalog.OPCUA_MANAGE})),
    (f"{INSTANCE}/credentials", "POST", frozenset({catalog.OPCUA_MANAGE})),
    (
        f"{INSTANCE}/trusted-certificates",
        "GET",
        frozenset({catalog.OPCUA_MANAGE}),
    ),
    (
        f"{INSTANCE}/trusted-certificates",
        "DELETE",
        frozenset({catalog.OPCUA_MANAGE}),
    ),
    (
        f"{OPCUA_PREFIX}/runtime-params",
        "GET",
        frozenset({catalog.OPCUA_VIEW}),
    ),
    (
        f"{OPCUA_PREFIX}/runtime-params/opcua",
        "PUT",
        frozenset({catalog.OPCUA_MANAGE}),
    ),
    (
        f"{OPCUA_PREFIX}/runtime-params/opcua:reset",
        "POST",
        frozenset({catalog.OPCUA_MANAGE}),
    ),
)


@pytest.mark.parametrize(("path", "method", "expected"), EXPECTED)
def test_each_endpoint_resolves_to_the_intended_codes(
    path: str, method: str, expected: frozenset[str]
) -> None:
    """验证各端点命中的规则权限码与预期一致。

    Args: path, method, expected。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None, f"{method} {path} 没有任何规则命中——闸 1 会拒绝"
    assert rule.permission_codes == expected


def test_no_opcua_endpoint_falls_through_to_another_service() -> None:
    """验证 OPC UA 端点仅命中本服务前缀下的规则。"""
    for path, method, _ in EXPECTED:
        rule = find_rule(catalog_rule_views(), path=path, method=method)
        assert rule is not None
        assert rule.path_pattern.startswith(OPCUA_PREFIX)


def test_a_viewer_cannot_start_or_stop_an_instance() -> None:
    """验证只读角色不具备实例启停与重启权限。"""
    viewer = frozenset(catalog.ROLES[1].codes)
    for verb in (":start", ":stop", ":restart"):
        rule = find_rule(
            catalog_rule_views(), path=f"{INSTANCE}{verb}", method="POST"
        )
        assert rule is not None
        assert not rule.permission_codes <= viewer


def test_a_viewer_cannot_read_credentials() -> None:
    """验证只读角色不能读取实例凭据信息。"""
    viewer = frozenset(catalog.ROLES[1].codes)
    rule = find_rule(
        catalog_rule_views(), path=f"{INSTANCE}/credentials", method="GET"
    )
    assert rule is not None
    assert not rule.permission_codes <= viewer


def test_write_value_is_not_swallowed_by_the_read_rule() -> None:
    """验证节点写值端点命中写操作规则并要求操作权限。"""
    rule = find_rule(catalog_rule_views(), path=f"{NODE}:write", method="POST")
    assert rule is not None
    assert rule.path_pattern.endswith(":write")
    assert rule.permission_codes == frozenset({catalog.OPCUA_OPERATE})


def test_a_viewer_cannot_modify_runtime_params() -> None:
    """验证只读角色不能修改或重置运行参数。"""
    viewer = frozenset(catalog.ROLES[1].codes)
    for method, path in (
        ("PUT", f"{OPCUA_PREFIX}/runtime-params/opcua"),
        ("POST", f"{OPCUA_PREFIX}/runtime-params/opcua:reset"),
    ):
        rule = find_rule(catalog_rule_views(), path=path, method=method)
        assert rule is not None
        assert not rule.permission_codes <= viewer
