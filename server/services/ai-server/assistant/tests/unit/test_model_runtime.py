"""验证共享模型客户端工厂按实际连接配置决定缓存与客户端复用契约。"""

from dataclasses import dataclass, field, replace

import pytest
from pydantic import SecretStr

from ai_server.model_runtime import ModelClientsFactory


@dataclass(frozen=True)
class _Settings:
    """用于测试客户端复用的最小连接配置对象。"""

    platform_base_url: str = "http://platform"
    edge_service_key: SecretStr = field(
        default_factory=lambda: SecretStr("test-key")
    )
    llm_catalog_timeout_s: float = 3
    llm_catalog_refresh_s: float = 10
    llm_login_timeout_s: float = 15


def test_equivalent_settings_share_cache_and_token_client() -> None:
    """验证等价配置共享目录缓存与令牌客户端且不同工厂互不共享。"""
    factory = ModelClientsFactory()
    first = factory.build(_Settings())
    same = factory.build(_Settings(platform_base_url="http://platform/"))
    other_process = ModelClientsFactory().build(_Settings())

    assert same.catalog is first.catalog
    assert same.tokens is first.tokens
    assert other_process.catalog is not first.catalog


@pytest.mark.parametrize(
    ("field", "value", "is_catalog_shared", "is_token_client_shared"),
    [
        ("platform_base_url", "http://other", False, False),
        ("edge_service_key", SecretStr("other-key"), False, False),
        ("llm_catalog_timeout_s", 6, False, True),
        ("llm_catalog_refresh_s", 12, False, True),
        ("llm_login_timeout_s", 20, True, False),
    ],
)
def test_only_matching_configurations_share_clients(
    field: str,
    value: str | SecretStr | int,
    is_catalog_shared: bool,
    is_token_client_shared: bool,
) -> None:
    """验证仅相关配置完全一致的实例才会共享对应客户端。

    Args: field, value, is_catalog_shared, is_token_client_shared。
    """
    factory = ModelClientsFactory()
    settings = _Settings()
    first = factory.build(settings)
    second = factory.build(replace(settings, **{field: value}))

    assert (first.catalog is second.catalog) is is_catalog_shared
    assert (first.tokens is second.tokens) is is_token_client_shared
