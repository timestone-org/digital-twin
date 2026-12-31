"""验证所依赖的 langchain_openai ChatGPT OAuth 上游常量契约。"""

import langchain_openai.chatgpt_oauth as upstream

from ai_server.apps.llm_providers.services.tokens import (
    CLAIMS_NAMESPACE,
)


def test_the_names_we_borrow_are_still_there() -> None:
    """验证上游模块仍导出所需的常量与辅助函数名称。"""
    borrowed = (
        "CHATGPT_CLIENT_ID",
        "CHATGPT_TOKEN_URL",
        "CHATGPT_DEVICE_CODE_URL",
        "CHATGPT_DEVICE_TOKEN_URL",
        "CHATGPT_DEVICE_REDIRECT_URI",
        "DEFAULT_SCOPE",
        "decode_jwt_claims",
    )
    missing = [name for name in borrowed if not hasattr(upstream, name)]
    assert missing == []


def test_the_endpoints_are_still_https_urls() -> None:
    """验证上游 OAuth 端点地址仍为 HTTPS URL。"""
    for name in (
        "CHATGPT_TOKEN_URL",
        "CHATGPT_DEVICE_CODE_URL",
        "CHATGPT_DEVICE_TOKEN_URL",
    ):
        value = getattr(upstream, name)
        assert isinstance(value, str)
        assert value.startswith("https://")


def test_the_scope_still_asks_for_offline_access() -> None:
    """验证默认授权 scope 仍包含 offline_access。"""
    assert "offline_access" in upstream.DEFAULT_SCOPE


def test_the_claims_namespace_matches_the_one_we_read() -> None:
    """验证上游 JWT claims 命名空间与本地常量一致。"""
    assert upstream.CHATGPT_AUTH_CLAIMS_NAMESPACE == CLAIMS_NAMESPACE
