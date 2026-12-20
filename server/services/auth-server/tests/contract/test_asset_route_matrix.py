"""验证素材与特效插件路由在网关规则目录中的权限判定契约。"""

import pytest

from auth_server.apps.auth import catalog
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

PLATFORM_PREFIX = "/api/v1/platform"  # 平台接口前缀
SAMPLE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 示例资源标识
ASSETS = f"{PLATFORM_PREFIX}/assets"  # 素材集合路径
ASSET = f"{ASSETS}/{SAMPLE_ID}"  # 单个素材路径
PLUGINS = f"{PLATFORM_PREFIX}/effect-plugins"  # 特效插件集合路径
PLUGIN = f"{PLUGINS}/{SAMPLE_ID}"  # 单个特效插件路径
PLUGIN_VERSION = f"{PLUGIN}/versions/1.0.0"  # 特效插件版本路径

VIEW = frozenset({catalog.ASSET_VIEW})  # 素材查看权限集合
MANAGE = frozenset({catalog.ASSET_MANAGE})  # 素材管理权限集合
# 特效插件管理权限集合
PLUGIN_MANAGE = frozenset({catalog.EFFECT_PLUGIN_MANAGE})
ASSET_CODES = VIEW | MANAGE | PLUGIN_MANAGE  # 素材面全部权限码

EXPECTED: tuple[tuple[str, str, frozenset[str]], ...] = (  # 端点期望权限映射
    (ASSETS, "GET", VIEW),
    (f"{ASSETS}/kinds", "GET", VIEW),
    (ASSET, "GET", VIEW),
    (f"{ASSETS}:presign-upload", "POST", MANAGE),
    (f"{ASSET}:finalize", "POST", MANAGE),
    (f"{ASSET}:recompress", "POST", MANAGE),
    (f"{ASSET}:presign-replacement", "POST", MANAGE),
    (f"{ASSET}:replace", "POST", MANAGE),
    (ASSET, "PATCH", MANAGE),
    (ASSET, "DELETE", MANAGE),
    (PLUGINS, "GET", VIEW),
    (PLUGIN, "GET", VIEW),
    (f"{PLUGIN}/references", "GET", VIEW),
    (f"{PLUGIN_VERSION}/files/plugin.json", "GET", VIEW),
    (f"{PLUGINS}:import", "POST", PLUGIN_MANAGE),
    (f"{PLUGIN}:thumbnail", "POST", PLUGIN_MANAGE),
    (f"{PLUGIN_VERSION}:publish", "POST", PLUGIN_MANAGE),
    (f"{PLUGIN_VERSION}:deprecate", "POST", PLUGIN_MANAGE),
    (f"{PLUGIN_VERSION}:disable", "POST", PLUGIN_MANAGE),
    (PLUGIN_VERSION, "DELETE", PLUGIN_MANAGE),
)

ASSET_ROUTE_COUNT = 20  # 素材面端点总数


def test_the_documented_face_covers_every_asset_route() -> None:
    """验证期望矩阵覆盖全部素材面端点。"""
    assert len(EXPECTED) == ASSET_ROUTE_COUNT


@pytest.mark.parametrize(("path", "method", "expected"), EXPECTED)
def test_each_endpoint_resolves_to_the_intended_codes(
    path: str, method: str, expected: frozenset[str]
) -> None:
    """验证每个素材面端点均匹配到期望的权限码。

    Args: path, method, expected。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None, f"{method} {path} 没有任何规则命中——闸 1 会拒绝"
    assert rule.permission_codes == expected


def test_no_asset_route_falls_through_to_the_platform_catch_all() -> None:
    """验证素材面端点不落入平台兜底规则。"""
    for path, method, _ in EXPECTED:
        rule = find_rule(catalog_rule_views(), path=path, method=method)
        assert rule is not None
        assert rule.permission_codes <= ASSET_CODES


def test_reading_never_needs_the_manage_code() -> None:
    """验证素材读取端点仅需查看权限。"""
    for path in (ASSETS, f"{ASSETS}/kinds", ASSET):
        rule = find_rule(catalog_rule_views(), path=path, method="GET")
        assert rule is not None
        assert rule.permission_codes == VIEW
