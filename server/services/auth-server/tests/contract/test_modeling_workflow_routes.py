"""工作流训练、定时和发布入口在边缘采用各自操作权限。"""

import pytest

from auth_server.apps.auth.catalog import DATASET_MANAGE, MODELING_PUBLISH
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

PREFIX = "/api/v1/platform"  # 平台接口前缀


@pytest.mark.parametrize(
    ("method", "suffix", "code"),
    [
        ("POST", "/modeling-pipelines/workflow:run", "modeling:run"),
        ("PUT", "/modeling-pipelines/workflow/schedule", "modeling:run"),
        ("GET", "/modeling-pipelines/workflow/schedule", "modeling:view"),
        ("POST", "/modeling-runs/run:deploy", "modeling:publish"),
        ("DELETE", "/modeling-runs/run", "modeling:publish"),
        ("POST", "/modeling-runs/run:delete", "modeling:publish"),
        ("POST", "/modeling-model-versions/version:delete", "modeling:publish"),
        ("POST", "/modeling-pipelines/workflow:delete", "modeling:manage"),
        (
            "POST",
            "/modeling-templates/template:create-workflow",
            "modeling:manage",
        ),
        ("GET", "/modeling-runs/run", "modeling:view"),
        ("GET", "/modeling-runs/run/operator-results", "modeling:view"),
        ("POST", "/modeling-runs/run:cancel", "modeling:run"),
    ],
)
def test_workflow_operation_permissions(method: str, suffix: str, code: str):
    """验证各工作流操作端点匹配到对应的权限码。

    Args: method, suffix, code。
    """
    rule = find_rule(catalog_rule_views(), path=PREFIX + suffix, method=method)
    assert rule is not None
    assert rule.permission_codes == frozenset((code,))


def test_formula_registration_requires_both_permissions() -> None:
    """验证公式注册端点同时要求模型发布与台账管理权限。"""
    rule = find_rule(
        catalog_rule_views(),
        path=f"{PREFIX}/modeling-model-versions/version:register-formula",
        method="POST",
    )
    assert rule is not None
    expected = frozenset({MODELING_PUBLISH, DATASET_MANAGE})
    assert rule.permission_codes == expected
    assert rule.match_mode == "all"
