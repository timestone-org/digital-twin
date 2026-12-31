"""验证订阅模型适配器依赖的上游接口面与运行约束契约。"""

from dataclasses import dataclass

from langchain_openai.chat_models import codex as upstream

from llmcore.codex import StoredTokenProvider, build_codex_model


@dataclass(frozen=True)
class _Token:
    """提供测试用的令牌数据结构。"""

    access_token: str = "at-1"
    account_id: str | None = "acc-1"


class _Source:
    """提供测试用的固定令牌来源。"""

    async def usable(self, provider: str) -> _Token:
        """返回指定提供方的测试令牌。

        Args: provider。
        """
        assert provider == "p1"
        return _Token()


def test_the_codex_chat_model_is_still_where_we_look_for_it() -> None:
    """验证上游订阅聊天模型入口仍可定位。"""
    assert hasattr(upstream, "_ChatOpenAICodex")


def test_the_codex_chat_model_still_forces_the_wire_level_fields() -> None:
    """验证上游模型强制保留既定的协议字段取值。"""
    forced = (
        upstream._FORCED_VALUES
    )  # pyright: ignore[reportPrivateUsage]  # 核验上游强制字段
    assert forced["use_responses_api"] is True
    assert forced["store"] is False
    assert forced["streaming"] is True


def test_the_codex_base_url_still_points_at_the_backend() -> None:
    """验证上游默认基础地址仍指向目标后端前缀。"""
    assert upstream.CHATGPT_CODEX_BASE_URL.startswith(
        "https://chatgpt.com/backend-api"
    )


def test_the_account_id_header_is_still_the_one_we_fill() -> None:
    """验证上游账号标识请求头名称符合预期。"""
    assert upstream.ACCOUNT_ID_HEADER.lower() == "chatgpt-account-id"


# fmt: off
async def test_the_async_request_path_still_comes_back_for_a_sync_token(
) -> None:
    # fmt: on
    """验证异步请求链路能通过同步令牌提供者获取访问令牌。"""
    model = build_codex_model(
        model="some-codex",
        token_provider=StoredTokenProvider(_Source(), "p1", seed=_Token()),
        effort="medium",
        timeout_s=1.0,
        originator="tests",
    )
    provider = (
        model.root_async_client._api_key_provider  # pyright: ignore[reportPrivateUsage, reportAttributeAccessIssue]  # 核验异步鉴权回调
    )
    assert await provider() == "at-1"
