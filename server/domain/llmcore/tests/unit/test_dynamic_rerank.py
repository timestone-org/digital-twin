"""验证动态重排适配器在端点解析、方言校验、客户端复用与关闭上的契约。"""

import httpx
import pytest
from pydantic import SecretStr

from llmcore import (
    DynamicRerankAdapter,
    RerankEndpoint,
    RerankScore,
    RerankUnavailable,
)
from llmcore.rerank import (
    DIALECT_DASHSCOPE,
    DIALECT_JINA,
    Reranker,
    UnknownRerankDialect,
)


def _endpoint(
    model: str = "rerank-1", dialect: str = DIALECT_JINA
) -> RerankEndpoint:
    """构造测试用重排端点配置。

    Args: model, dialect。
    """
    return RerankEndpoint(
        base_url="https://endpoint/v1",
        api_key=SecretStr("k1"),
        model=model,
        timeout_s=5.0,
        dialect=dialect,
    )


class _Switch:
    """提供可切换端点的测试解析器。"""

    def __init__(self, endpoint: RerankEndpoint | None) -> None:
        """初始化测试端点解析器。

        Args: endpoint。
        """
        self.endpoint = endpoint
        self.refreshed = 0

    def resolve(self) -> RerankEndpoint | None:
        """返回当前配置的端点。"""
        return self.endpoint

    async def refresh(self) -> None:
        """记录一次刷新回调调用。"""
        self.refreshed += 1


def test_it_satisfies_the_rerank_protocol() -> None:
    """验证动态重排适配器满足重排协议。"""
    made = DynamicRerankAdapter(resolve=_Switch(_endpoint()).resolve)
    assert isinstance(made, Reranker)


def test_readiness_follows_the_resolver() -> None:
    """验证就绪状态、模型名与方言随解析结果同步变化。"""
    switch = _Switch(None)
    made = DynamicRerankAdapter(resolve=switch.resolve)
    assert made.is_ready is False
    assert made.model is None
    assert made.dialect == ""
    switch.endpoint = _endpoint(dialect=DIALECT_DASHSCOPE)
    assert made.is_ready is True
    assert made.model == "rerank-1"
    assert made.dialect == DIALECT_DASHSCOPE


async def test_no_endpoint_means_a_named_refusal_not_an_empty_list() -> None:
    """验证缺少可用端点时抛出不可用异常而非返回空列表。"""
    made = DynamicRerankAdapter(resolve=_Switch(None).resolve)
    with pytest.raises(RerankUnavailable):
        await made.rerank("问", ["甲"], top_n=1)


async def test_the_refresh_hook_runs_before_each_call() -> None:
    """验证重排调用前触发刷新钩子。"""
    switch = _Switch(None)
    made = DynamicRerankAdapter(resolve=switch.resolve, refresh=switch.refresh)
    with pytest.raises(RerankUnavailable):
        await made.rerank("问", ["甲"], top_n=1)
    assert switch.refreshed == 1


class _FakeInner:
    """记录调用参数的重排调用替身。"""

    def __init__(self) -> None:
        """初始化重排调用替身。"""
        self.asked: list[tuple[str, list[str], int]] = []

    async def rerank(
        self, query: str, documents: list[str], *, top_n: int
    ) -> list[RerankScore]:
        """记录重排请求并返回固定分值。

        Args: query, documents, top_n。
        """
        self.asked.append((query, list(documents), top_n))
        return [RerankScore(index=0, score=0.5)]


async def test_a_resolved_endpoint_goes_through_to_the_call_face(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证解析出端点后将重排请求转发给对应适配器。

    Args: monkeypatch。
    """
    switch = _Switch(_endpoint())
    made = DynamicRerankAdapter(resolve=switch.resolve, refresh=switch.refresh)
    inner = _FakeInner()
    monkeypatch.setattr(made, "_reranker_for", lambda _endpoint: inner)
    ranked = await made.rerank("问", ["甲", "乙"], top_n=1)
    assert ranked == [RerankScore(index=0, score=0.5)]
    assert inner.asked == [("问", ["甲", "乙"], 1)]
    assert switch.refreshed == 1


def test_an_unknown_dialect_is_refused_instead_of_silently_defaulting() -> None:
    """验证未知重排方言被明确拒绝。"""
    made = DynamicRerankAdapter(
        resolve=_Switch(_endpoint(dialect="cohere-v3")).resolve
    )
    with pytest.raises(UnknownRerankDialect):
        made._reranker_for(  # pyright: ignore[reportPrivateUsage]
            _endpoint(dialect="cohere-v3")
        )


def test_one_http_client_serves_every_endpoint_it_ever_resolves() -> None:
    """验证不同重排端点共享同一 HTTP 客户端。"""
    switch = _Switch(_endpoint())
    made = DynamicRerankAdapter(resolve=switch.resolve)
    first = made._reranker_for(  # pyright: ignore[reportPrivateUsage]
        _endpoint()
    )
    again = made._reranker_for(  # pyright: ignore[reportPrivateUsage]
        _endpoint(model="rerank-2", dialect=DIALECT_DASHSCOPE)
    )
    assert first.client is again.client
    assert isinstance(first.client, httpx.AsyncClient)
    assert again.dialect.code == DIALECT_DASHSCOPE
    assert again.id == made.id


async def test_aclose_releases_shared_http_client_idempotently() -> None:
    """验证关闭操作幂等释放共享客户端且后续可重建。"""
    made = DynamicRerankAdapter(resolve=_Switch(_endpoint()).resolve)
    await made.aclose()

    built = made._reranker_for(  # pyright: ignore[reportPrivateUsage]
        _endpoint()
    )
    client = built.client
    assert not client.is_closed

    await made.aclose()
    assert client.is_closed
    await made.aclose()
    rebuilt = made._reranker_for(  # pyright: ignore[reportPrivateUsage]
        _endpoint()
    )
    assert rebuilt.client is not client
    assert not rebuilt.client.is_closed
    await made.aclose()
    assert rebuilt.client.is_closed
