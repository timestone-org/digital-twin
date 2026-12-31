"""验证订阅令牌提供者在凭据透传、同步快照读取与标识透传上的契约。"""

from dataclasses import dataclass

import pytest

from llmcore.codex.tokens import StoredTokenProvider


@dataclass(frozen=True)
class _Token:
    """测试用令牌数据。"""

    access_token: str = "at-1"
    account_id: str | None = "acc-1"


class _Source:
    """测试用令牌来源替身。"""

    def __init__(self, token: _Token | None = None) -> None:
        """初始化测试令牌来源。

        Args: token。
        """
        self.asked: list[str] = []
        self._token = token or _Token()

    async def usable(self, provider: str) -> _Token:
        """返回测试令牌并记录请求的提供方标识。

        Args: provider。
        """
        self.asked.append(provider)
        return self._token


async def test_the_access_token_comes_from_the_source() -> None:
    """验证异步读取返回来源提供的访问令牌。"""
    provider = StoredTokenProvider(_Source(), "p1")
    assert await provider.aget_access_token() == "at-1"


async def test_the_account_id_rides_along() -> None:
    """验证异步读取令牌时保留账号标识。"""
    provider = StoredTokenProvider(_Source(), "p1")
    assert (await provider.aget_token()).account_id == "acc-1"


async def test_the_refresh_token_never_leaves_the_owner() -> None:
    """验证向外返回的令牌不携带真实访问凭据作为刷新令牌。"""
    token = await StoredTokenProvider(_Source(), "p1").aget_token()
    assert token.refresh_token != "at-1"


async def test_it_asks_for_the_provider_it_was_built_for() -> None:
    """验证按构造时传入的提供方标识向来源请求令牌。"""
    source = _Source()
    provider = StoredTokenProvider(source, "8f0c1e3a-uuid-like")
    await provider.aget_access_token()
    assert source.asked == ["8f0c1e3a-uuid-like"]


# fmt: off
async def test_the_sync_path_answers_from_the_snapshot_without_going_out(
) -> None:
# fmt: on
    """验证同步读取仅返回已缓存快照且不再次请求来源。"""
    source = _Source()
    provider = StoredTokenProvider(source, "p1")
    await provider.aget_token()
    assert provider.get_access_token() == "at-1"
    assert provider.get_token().account_id == "acc-1"
    assert len(source.asked) == 1


async def test_the_snapshot_follows_the_latest_async_fetch() -> None:
    """验证异步获取新令牌后同步快照同步更新。"""
    source = _Source()
    provider = StoredTokenProvider(
        source, "p1", seed=_Token(access_token="at-0")
    )
    assert provider.get_access_token() == "at-0"
    await provider.aget_access_token()
    assert provider.get_access_token() == "at-1"


def test_a_seeded_provider_answers_before_any_async_call() -> None:
    """验证提供初始令牌后在异步拉取前即可同步读取。"""
    provider = StoredTokenProvider(_Source(), "p1", seed=_Token())
    assert provider.get_access_token() == "at-1"


def test_an_unseeded_sync_call_refuses_instead_of_blocking_the_loop() -> None:
    """验证无初始快照时同步读取抛出异常而不隐式拉取。"""
    provider = StoredTokenProvider(_Source(), "p1")
    with pytest.raises(RuntimeError):
        provider.get_access_token()
    with pytest.raises(RuntimeError):
        provider.get_token()
