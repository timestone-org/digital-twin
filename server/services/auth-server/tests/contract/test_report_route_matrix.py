"""验证报告相关接口的边缘规则覆盖范围与权限等级契约。"""

import json
from pathlib import Path

import pytest

from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

SPEC = (  # 平台服务 OpenAPI 规范路径
    Path(__file__).resolve().parents[5]
    / "server/services/platform-server/openapi.json"
)
_METHODS = frozenset(("get", "post", "put", "patch", "delete"))  # HTTP 方法集


def cases():
    """提取 OpenAPI 规范中所有报告接口的方法与路径组合。"""
    paths = json.loads(SPEC.read_text())["paths"]
    return [
        (method.upper(), path)
        for path, operations in paths.items()
        if path.startswith("/api/v1/platform/report-")
        for method in operations
        if method in _METHODS
    ]


def expected(method: str, path: str) -> frozenset[str]:
    """计算指定报告接口预期的权限码集合。

    Args: method, path。
    """
    if path.endswith("/files") or (
        method == "POST" and path.endswith("/report-renders")
    ):
        return frozenset(("report:render",))
    if method == "GET":
        return frozenset(("report:view",))
    if "/report-schedules" in path:
        return frozenset(("report:schedule",))
    return frozenset(("report:manage",))


@pytest.mark.parametrize(("method", "path"), cases())
def test_report_edge_permissions(method, path):
    """验证各报告接口命中的边缘规则权限码与预期一致。

    Args: method, path。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None
    assert frozenset(rule.permission_codes) == expected(method, path)
