"""空调发现接口与预测工作流的边缘授权契约。"""

import pytest

from auth_server.apps.auth.catalog import (
    AC_MANAGE,
    AC_VIEW,
    MODELING_PUBLISH,
    MODELING_VIEW,
)
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

PREFIX = "/api/v1/platform"  # 平台接口前缀


@pytest.mark.parametrize(
    ("method", "suffix", "codes"),
    [
        ("POST", "/ac-models/model:predict-shutdown-loss", (AC_VIEW,)),
        ("POST", "/ac-models/model/publication:publish", (AC_MANAGE,)),
        ("PUT", "/ac-models/model/publication", (AC_MANAGE,)),
        ("POST", "/ac-models/model:retrain", (AC_MANAGE,)),
        ("GET", "/ac-datasets/raw_minute/source-objects", (AC_MANAGE,)),
        (
            "PUT",
            "/ac-models/model/workflow-bindings",
            (AC_MANAGE, MODELING_PUBLISH),
        ),
        (
            "GET",
            "/ac-models/model/workflow-candidates",
            (AC_VIEW, MODELING_VIEW),
        ),
    ],
)
def test_hvac_endpoint_permissions(
    method: str, suffix: str, codes: tuple[str, ...]
) -> None:
    """验证空调与工作流端点匹配到期望的权限组合。

    Args: method, suffix, codes。
    """
    rule = find_rule(catalog_rule_views(), path=PREFIX + suffix, method=method)
    assert rule is not None
    assert rule.permission_codes == frozenset(codes)
    assert rule.match_mode == "all"
