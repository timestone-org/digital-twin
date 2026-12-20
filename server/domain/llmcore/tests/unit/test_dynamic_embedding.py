"""验证动态嵌入适配器在端点解析、复用、切换回收与缺席拒绝上的契约。"""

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
    """构造测试用嵌入端点配置。

    Args: model, key, dimensions。
    """
    return EmbeddingEndpoint(
        base_url="https://endpoint/v1",
        api_key=SecretStr(key),
        model=model,
        timeout_s=5.0,
        dimensions=dimensions,
    )


class _Switch:
    """提供可切换端点的测试解析器。"""

    def __init__(self, endpoint: EmbeddingEndpoint | None) -> None:
        """初始化测试端点解析器。

        Args: endpoint。
        """
        self.endpoint = endpoint
        self.refreshed = 0

    def resolve(self) -> EmbeddingEndpoint | None:
        """返回当前配置的端点。"""
        return self.endpoint

    async def refresh(self) -> None:
        """记录一次刷新回调调用。"""
        self.refreshed += 1


class _FakeInner:
    """记录调用请求的嵌入适配器替身。"""

    def __init__(self, model: str) -> None:
        """初始化测试适配器替身。

        Args: model。
        """
        self.model = model
        self.asked: list[list[str]] = []

    async def embed(self, texts: list[str]) -> list[list[float]]:
        """记录输入文本并返回固定向量。

        Args: texts。
        """
        self.asked.append(list(texts))
        return [[1.0, 0.0, 0.0] for _ in texts]


def test_it_satisfies_the_embedding_protocol() -> None:
    """验证动态嵌入适配器满足嵌入协议。"""
    made = DynamicEmbeddingAdapter(resolve=_Switch(_endpoint()).resolve)
    assert isinstance(made, EmbeddingAdapter)


def test_readiness_follows_the_resolver() -> None:
    """验证就绪状态、维度与模型名随解析结果同步变化。"""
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
    """验证缺少可用端点时抛出停用异常而非返回空向量。"""
    made = DynamicEmbeddingAdapter(resolve=_Switch(None).resolve)
    with pytest.raises(ModelDisabled):
        await made.embed(["甲"])


async def test_the_refresh_hook_runs_before_each_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证每次嵌入调用前均触发刷新钩子。

    Args: monkeypatch。
    """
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
    """验证端点未变时复用适配器且变更后重建。"""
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
    """验证生成的适配器保留端点的地址、维度与标识。"""
    made = DynamicEmbeddingAdapter(resolve=_Switch(_endpoint()).resolve)
    built = made._adapter_for(
        _endpoint()
    )  # pyright: ignore[reportPrivateUsage]
    client: Any = built.client
    assert str(client.base_url).startswith("https://endpoint/v1")
    assert built.dimensions == 3
    assert built.id == made.id


def test_a_corrected_dimension_count_rebuilds_the_client() -> None:
    """验证端点维度变更后重建适配器。"""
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
    """验证请求途中目录变更不影响当前批次的向量空间标识。

    Args: monkeypatch。
    """
    switch = _Switch(_endpoint())
    made = DynamicEmbeddingAdapter(resolve=switch.resolve)

    class SwitchingInner(_FakeInner):
        """在调用过程中切换端点的测试替身。"""

        async def embed(self, texts: list[str]) -> list[list[float]]:
            """切换端点后委托父类返回固定向量。

            Args: texts。
            """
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
    """记录创建与关闭次数的客户端替身。"""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        gate: asyncio.Event | None = None,
        entered: asyncio.Event | None = None,
        **options: Any,
    ) -> None:
        """初始化测试客户端替身。

        Args: base_url, api_key, gate, entered, options。
        """
        self.base_url = base_url
        self.api_key = api_key
        self.options = options
        self.closed = 0
        self._gate = gate
        self._entered = entered
        self.embeddings = self

    async def create(self, *, model: str, input: list[str]) -> Any:
        """模拟创建向量响应。

        Args: model, input。
        """
        del model
        if self._entered is not None:
            self._entered.set()
        if self._gate is not None:
            await self._gate.wait()

        class _Row:
            """测试用单条向量响应。"""

            def __init__(self, index: int) -> None:
                """初始化单条向量响应。

                Args: index。
                """
                self.index = index
                self.embedding = [1.0, 0.0, 0.0]

        class _Answer:
            """测试用向量批次响应。"""

            def __init__(self, count: int) -> None:
                """初始化批次响应。

                Args: count。
                """
                self.data = [_Row(index) for index in range(count)]

        return _Answer(len(input))

    async def close(self) -> None:
        """累计一次关闭调用。"""
        self.closed += 1


async def test_endpoint_change_closes_retired_client_and_aclose_cleans_up(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证端点切换关闭旧客户端且重复关闭保持幂等。

    Args: monkeypatch。
    """
    created: list[_TrackingOpenAiClient] = []

    def build_client(**kwargs: Any) -> _TrackingOpenAiClient:
        """创建并记录测试客户端。

        Args: kwargs。
        """
        client = _TrackingOpenAiClient(**kwargs)
        created.append(client)
        return client

    monkeypatch.setattr("llmcore.dynamic_embedding.AsyncOpenAI", build_client)
    switch = _Switch(_endpoint(key="k1"))
    made = DynamicEmbeddingAdapter(resolve=switch.resolve)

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
    await made.aclose()
    assert created[1].closed == 1


async def test_concurrent_endpoint_change_waits_for_inflight_before_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证并发请求未完成前不提前关闭待退役客户端。

    Args: monkeypatch。
    """
    entered = asyncio.Event()
    release = asyncio.Event()
    created: list[_TrackingOpenAiClient] = []

    def build_client(**kwargs: Any) -> _TrackingOpenAiClient:
        """创建并记录带门控的测试客户端。

        Args: kwargs。
        """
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

    switch.endpoint = _endpoint(key="k2")
    await made.embed(["乙"])
    assert len(created) == 2
    assert created[0].closed == 0

    release.set()
    await first_task
    assert created[0].closed == 1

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
