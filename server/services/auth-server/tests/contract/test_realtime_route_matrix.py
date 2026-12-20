"""验证 `/api/v1/realtime` 各端点在边缘规则目录中的权限判定契约。"""

import pytest

from auth_server.apps.auth import catalog
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

REALTIME_PREFIX = "/api/v1/realtime"  # 实时服务接口前缀

# 端点与期望权限码映射（空集合表示任意已登录用户放行）
EXPECTED: tuple[tuple[str, str, frozenset[str]], ...] = (
    (f"{REALTIME_PREFIX}/health", "GET", frozenset()),
    (f"{REALTIME_PREFIX}/ready", "GET", frozenset()),
    (f"{REALTIME_PREFIX}/docs", "GET", frozenset()),
    (f"{REALTIME_PREFIX}/redoc", "GET", frozenset()),
    (f"{REALTIME_PREFIX}/openapi.json", "GET", frozenset()),
    (f"{REALTIME_PREFIX}/ws", "GET", frozenset()),
)


@pytest.mark.parametrize(("path", "method", "expected"), EXPECTED)
def test_each_endpoint_resolves_to_the_intended_codes(
    path: str, method: str, expected: frozenset[str]
) -> None:
    """验证各实时服务端点命中的规则权限码与预期一致。

    Args: path, method, expected。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None, f"{method} {path} 没有任何规则命中，闸 1 会直接拒"
    assert rule.permission_codes == expected


def test_websocket_endpoint_carries_no_permission_code() -> None:
    """验证 WebSocket 端点不绑定边缘权限码。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{REALTIME_PREFIX}/ws", method="GET"
    )
    assert rule is not None
    assert rule.permission_codes == frozenset()


def test_realtime_section_adds_no_permission_code() -> None:
    """验证权限目录不包含 `realtime:` 前缀的权限码。"""
    assert not any(code.startswith("realtime:") for code in catalog.ALL_CODES)


def test_internal_push_endpoint_has_no_seeded_rule() -> None:
    """验证内部推送端点不在边缘规则目录中。"""
    assert (
        find_rule(
            catalog_rule_views(),
            path="/internal/v1/realtime/publish",
            method="POST",
        )
        is None
    )
