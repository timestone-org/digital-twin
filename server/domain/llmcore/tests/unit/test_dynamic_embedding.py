"""动态嵌入适配器：端点由口子随时给，换了就换客户端，没有就如实缺席。

守两条：端点没变时**复用**同一个客户端（现造一个等于每次新开一组连接，跑久
了端口耗尽），以及解不出端点时抛 `ModelDisabled` 而不是回空向量。
"""

import asyncio
from typing import Any

import pytest
from pydantic import SecretStr

from llmcore import (
    DynamicEmbeddingAdapter,
    EmbeddingAdapter,
    EmbeddingEndpoint,
    ModelDisabled,
)
from llmcore.dynamic_embedding import OpenAiCompatEmbeddingAdapter


def _endpoint(
    model: str = "embed-1", key: str = "k1", dimensions: int = 3
) -> EmbeddingEndpoint:
    return EmbeddingEndpoint(
        base_url="https://endpoint/v1",
        api_key=SecretStr(key),
        model=model,
        timeout_s=5.0,
        dimensions=dimensions,
    )


class _Switch:
    """一个可以在用例里换端点的解析口子。"""

    def __init__(self, endpoint: EmbeddingEndpoint | None) -> None:
        self.endpoint = endpoint
        self.refreshed = 0

    def resolve(self) -> EmbeddingEndpoint | None:
        return self.endpoint

    async def refresh(self) -> None:
        self.refreshed += 1


class _FakeInner:
    """替掉真客户端的那一层：只记下被问了什么。"""

    def __init__(self, model: str) -> None:
        self.model = model
        self.asked: list[list[str]] = []

    async def embed(self, texts: list[str]) -> list[list[float]]:
        self.asked.append(list(texts))
        return [[1.0, 0.0, 0.0] for _ in texts]


def test_it_satisfies_the_embedding_protocol() -> None:
    made = DynamicEmbeddingAdapter(resolve=_Switch(_endpoint()).resolve)
    assert isinstance(made, EmbeddingAdapter)


def test_readiness_follows_the_resolver() -> None:
    switch = _Switch(None)
    made = DynamicEmbeddingAdapter(resolve=switch.resolve)
    assert made.is_ready is False
    assert made.dimensions == 0
    assert made.model is None
    switch.endpoint = _endpoint()
    assert made.is_ready is True
    assert made.dimensions == 3
    assert made.model == "embed-1"


async def test_no_endpoint_means_a_named_refusal_not_an_empty_vector() -> None:
    made = DynamicEmbeddingAdapter(resolve=_Switch(None).resolve)
    with pytest.raises(ModelDisabled):
        await made.embed(["甲"])


async def test_the_refresh_hook_runs_before_each_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    switch = _Switch(_endpoint())
    made = DynamicEmbeddingAdapter(
        resolve=switch.resolve, refresh=switch.refresh
    )
    inner = _FakeInner("embed-1")
    monkeypatch.setattr(made, "_adapter_for", lambda _endpoint: inner)
    await made.embed(["甲"])
    await made.embed(["乙"])
    assert switch.refreshed == 2
    assert inner.asked == [["甲"], ["乙"]]


def test_the_client_is_reused_until_the_endpoint_changes() -> None:
    switch = _Switch(_endpoint())
    made = DynamicEmbeddingAdapter(resolve=switch.resolve)
    first = made._adapter_for(
        _endpoint()
    )  # pyright: ignore[reportPrivateUsage]
    again = made._adapter_for(
        _endpoint()
    )  # pyright: ignore[reportPrivateUsage]
    assert first is again
    assert isinstance(first, OpenAiCompatEmbeddingAdapter)
    changed = made._adapter_for(  # pyright: ignore[reportPrivateUsage]
        _endpoint(key="k2")
    )
    assert changed is not first
    assert changed.model == "embed-1"


def test_the_built_client_carries_the_endpoint_shape() -> None:
    made = DynamicEmbeddingAdapter(resolve=_Switch(_endpoint()).resolve)
    built = made._adapter_for(
        _endpoint()
    )  # pyright: ignore[reportPrivateUsage]
    client: Any = built.client
    assert str(client.base_url).startswith("https://endpoint/v1")
    assert built.dimensions == 3
    assert built.id == made.id


def test_a_corrected_dimension_count_rebuilds_the_client() -> None:
    """⚠ 只改了登记维数时还复用旧的那个，`embed` 会一直按旧维数校验而报错。"""
    made = DynamicEmbeddingAdapter(resolve=_Switch(_endpoint()).resolve)
    first = made._adapter_for(  # pyright: ignore[reportPrivateUsage]
        _endpoint()
    )
    widened = made._adapter_for(  # pyright: ignore[reportPrivateUsage]
        _endpoint(dimensions=4)
    )
    assert widened is not first
    assert widened.dimensions == 4


async def test_catalog_change_during_request_keeps_the_original_space(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    switch = _Switch(_endpoint())
    made = DynamicEmbeddingAdapter(resolve=switch.resolve)

    class SwitchingInner(_FakeInner):
        async def embed(self, texts: list[str]) -> list[list[float]]:
            switch.endpoint = _endpoint(model="embed-2")
            return await super().embed(texts)

    monkeypatch.setattr(
        made, "_adapter_for", lambda _: SwitchingInner("embed-1")
    )
    first_space = made.identity
    batch = await made.embed_batch(["甲"])
    assert batch.vectors == [[1.0, 0.0, 0.0]]
    assert batch.model == "embed-1"
    assert batch.identity == first_space
    assert batch.identity != made.identity
    switch.endpoint = _endpoint(key="rotated")
    assert made.identity == first_space


class _TrackingOpenAiClient:
    """记录创建与关闭次数的假 AsyncOpenAI 客户端。"""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        gate: asyncio.Event | None = None,
        entered: asyncio.Event | None = None,
        **options: Any,
    ) -> None:
        self.base_url = base_url
        self.api_key = api_key
        self.options = options
        self.closed = 0
        self._gate = gate
        self._entered = entered
        self.embeddings = self

    async def create(self, *, model: str, input: list[str]) -> Any:
        del model
        if self._entered is not None:
            self._entered.set()
        if self._gate is not None:
            await self._gate.wait()

        class _Row:
            def __init__(self, index: int) -> None:
                self.index = index
                self.embedding = [1.0, 0.0, 0.0]

        class _Answer:
            def __init__(self, count: int) -> None:
                self.data = [_Row(index) for index in range(count)]

        return _Answer(len(input))

    async def close(self) -> None:
        self.closed += 1


async def test_endpoint_change_closes_retired_client_and_aclose_cleans_up(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created: list[_TrackingOpenAiClient] = []

    def build_client(**kwargs: Any) -> _TrackingOpenAiClient:
        client = _TrackingOpenAiClient(**kwargs)
        created.append(client)
        return client

    monkeypatch.setattr("llmcore.dynamic_embedding.AsyncOpenAI", build_client)
    switch = _Switch(_endpoint(key="k1"))
    made = DynamicEmbeddingAdapter(resolve=switch.resolve)

    # 尚未建立客户端时 aclose 幂等返回
    await made.aclose()

    await made.embed(["甲"])
    assert len(created) == 1
    assert created[0].closed == 0

    switch.endpoint = _endpoint(key="k2")
    await made.embed(["乙"])
    assert len(created) == 2
    assert created[0].closed == 1
    assert created[1].closed == 0

    await made.aclose()
    assert created[1].closed == 1
    # 再次关闭幂等，不重复关闭已释放客户端
    await made.aclose()
    assert created[1].closed == 1


async def test_concurrent_endpoint_change_waits_for_inflight_before_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    entered = asyncio.Event()
    release = asyncio.Event()
    created: list[_TrackingOpenAiClient] = []

    def build_client(**kwargs: Any) -> _TrackingOpenAiClient:
        if not created:
            client = _TrackingOpenAiClient(
                **kwargs, gate=release, entered=entered
            )
        else:
            client = _TrackingOpenAiClient(**kwargs)
        created.append(client)
        return client

    monkeypatch.setattr("llmcore.dynamic_embedding.AsyncOpenAI", build_client)
    switch = _Switch(_endpoint(key="k1"))
    made = DynamicEmbeddingAdapter(resolve=switch.resolve)

    first_task = asyncio.create_task(made.embed(["甲"]))
    await entered.wait()

    # 端点切换后发起第二路请求，不得提前关闭仍在途的第一路客户端
    switch.endpoint = _endpoint(key="k2")
    await made.embed(["乙"])
    assert len(created) == 2
    assert created[0].closed == 0

    release.set()
    await first_task
    assert created[0].closed == 1

    # 同客户端并发两次调用，前一次退出时计数递减但不清空，全部完成后关闭
    switch.endpoint = _endpoint(key="k2")
    second_entered = asyncio.Event()
    second_release = asyncio.Event()
    created[1]._entered = second_entered  # pyright: ignore[reportPrivateUsage]
    created[1]._gate = second_release  # pyright: ignore[reportPrivateUsage]
    inflight_a = asyncio.create_task(made.embed(["丙"]))
    await second_entered.wait()
    inflight_b = asyncio.create_task(made.embed(["丁"]))
    await asyncio.sleep(0)
    second_release.set()
    await asyncio.gather(inflight_a, inflight_b)

    await made.aclose()
    assert created[1].closed == 1
