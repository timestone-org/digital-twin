"""验证模型供应商与用途路由在网关规则目录中的权限判定契约。"""

import pytest

from auth_server.apps.auth import catalog
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

PLATFORM_PREFIX = "/api/v1/platform"  # 平台接口前缀
SAMPLE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 示例资源标识
PROVIDERS = f"{PLATFORM_PREFIX}/llm-providers"  # 供应商集合路径
PROVIDER = f"{PROVIDERS}/{SAMPLE_ID}"  # 单个供应商路径
PURPOSES = f"{PLATFORM_PREFIX}/llm-purposes"  # 模型用途集合路径
PURPOSE = f"{PURPOSES}/assistant.chat"  # 单个模型用途路径

VIEW = frozenset({catalog.LLM_VIEW})  # 模型配置查看权限集合
MANAGE = frozenset({catalog.LLM_MANAGE})  # 模型配置管理权限集合
LLM_CODES = VIEW | MANAGE  # 模型配置面全部权限码

EXPECTED: tuple[tuple[str, str, frozenset[str]], ...] = (  # 端点期望权限映射
    (PROVIDERS, "GET", VIEW),
    (PROVIDER, "GET", VIEW),
    (PROVIDERS, "POST", MANAGE),
    (PROVIDER, "PATCH", MANAGE),
    (PROVIDER, "DELETE", MANAGE),
    (f"{PROVIDERS}:probe", "POST", MANAGE),
    (f"{PROVIDER}:probe", "POST", MANAGE),
    (PURPOSES, "GET", VIEW),
    (PURPOSE, "PUT", MANAGE),
    (PURPOSE, "DELETE", MANAGE),
)

LLM_ROUTE_COUNT = 10  # 模型配置面端点总数


def test_the_documented_face_covers_every_llm_route() -> None:
    """验证期望矩阵覆盖全部模型配置面端点。"""
    assert len(EXPECTED) == LLM_ROUTE_COUNT


@pytest.mark.parametrize(("path", "method", "expected"), EXPECTED)
def test_each_endpoint_resolves_to_the_intended_codes(
    path: str, method: str, expected: frozenset[str]
) -> None:
    """验证每个模型配置面端点均匹配到期望的权限码。

    Args: path, method, expected。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None, f"{method} {path} 没有任何规则命中——闸 1 会拒绝"
    assert rule.permission_codes == expected


def test_no_llm_route_falls_through_to_the_platform_catch_all() -> None:
    """验证模型配置面端点不落入平台兜底规则。"""
    for path, method, _ in EXPECTED:
        rule = find_rule(catalog_rule_views(), path=path, method=method)
        assert rule is not None
        assert rule.permission_codes <= LLM_CODES


def test_reading_never_needs_the_manage_code() -> None:
    """验证模型配置读取端点仅需查看权限。"""
    for path in (PROVIDERS, PROVIDER, PURPOSES):
        rule = find_rule(catalog_rule_views(), path=path, method="GET")
        assert rule is not None
        assert rule.permission_codes == VIEW


def test_the_internal_catalog_is_not_a_public_route() -> None:
    """验证内部模型目录接口不存在对外授权规则。"""
    rule = find_rule(
        catalog_rule_views(),
        path="/internal/v1/platform/llm-catalog",
        method="GET",
    )
    assert rule is None
