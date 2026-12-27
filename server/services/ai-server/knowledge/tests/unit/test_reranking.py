"""验证重排层的协议一致性、失败分类与断路器行为。"""

from collections.abc import Sequence

import pytest

from knowledge_server.apps.knowledge.services.reranking import (
    NullReranker,
    RemoteReranker,
    Reranker,
    RerankFailed,
    build_reranker,
)
from lib.resilience import BreakerOpen, CircuitBreaker
from lib.testing.clock import FrozenClock
from llmcore import ModelRejected, ModelUnavailable, RerankUnavailable
from llmcore.rerank import RerankScore, UnknownRerankDialect


class _Adapter:
    """可预置就绪状态与异常的重排适配器替身。"""

    def __init__(
        self, *, is_ready: bool = True, raises: Exception | None = None
    ) -> None:
        """配置适配器替身状态。Args: is_ready, raises。"""
        self.id = "remote-rerank"
        self.is_ready = is_ready
        self.model = "rerank-1" if is_ready else None
        self.raises = raises
        self.asked: list[tuple[str, list[str], int]] = []

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """记录调用并返回预置结果或异常。Args: query, documents, top_n。"""
        self.asked.append((query, list(documents), top_n))
        if self.raises is not None:
            raise self.raises
        return [
            RerankScore(index=1, score=0.8),
            RerankScore(index=0, score=0.2),
        ]


def _breaker() -> CircuitBreaker:
    """创建测试用断路器。"""
    return CircuitBreaker(
        name="test:rerank", failure_threshold=2, reset_after_s=60.0
    )


def _made(adapter: _Adapter, breaker: CircuitBreaker) -> Reranker:
    """基于适配器与断路器构建重排器。Args: adapter, breaker。"""
    return build_reranker(
        adapter,  # pyright: ignore[reportArgumentType]
        breaker,
    )


def test_both_implementations_satisfy_the_protocol() -> None:
    """验证空重排器与远端重排器均符合协议。"""
    assert isinstance(NullReranker(), Reranker)
    assert isinstance(_made(_Adapter(), _breaker()), Reranker)


async def test_the_null_lane_refuses_by_name_instead_of_returning_nothing() -> (
    None
):
    """验证空重排器显式抛出失败而非返回空结果。"""
    with pytest.raises(RerankFailed):
        await NullReranker().rerank("问", ["甲"], top_n=1)


def test_readiness_and_the_model_name_come_from_the_adapter() -> None:
    """验证重排器标识、就绪态与模型名来自适配器。"""
    assert _made(_Adapter(), _breaker()).id == "remote-rerank"
    absent = _made(_Adapter(is_ready=False), _breaker())
    assert absent.can_rerank is False
    assert absent.model is None
    present = _made(_Adapter(), _breaker())
    assert present.can_rerank is True
    assert present.model == "rerank-1"


async def test_a_successful_call_passes_the_batch_through() -> None:
    """验证成功调用透传候选批次并返回重排结果。"""
    adapter = _Adapter()
    made = await _made(adapter, _breaker()).rerank("问", ["甲", "乙"], top_n=2)
    assert [one.index for one in made] == [1, 0]
    assert adapter.asked == [("问", ["甲", "乙"], 2)]


@pytest.mark.parametrize(
    "raised",
    [
        ModelRejected("端点拒了凭据"),
        RerankUnavailable("这套部署没有接重排档"),
        UnknownRerankDialect("这一侧没装叫 cohere-v3 的重排线形"),
    ],
    ids=["我们发错了", "没接", "方言没装"],
)
async def test_our_own_mistakes_never_open_the_breaker(
    raised: Exception,
) -> None:
    """验证配置或调用方错误不会打开断路器。Args: raised。"""
    breaker = _breaker()
    made = _made(_Adapter(raises=raised), breaker)
    for _ in range(3):
        with pytest.raises(RerankFailed):
            await made.rerank("问", ["甲"], top_n=1)
    breaker.guard()


async def test_downstream_trouble_opens_the_breaker() -> None:
    """验证下游不可用达到阈值后打开断路器。"""
    breaker = _breaker()
    made = _made(_Adapter(raises=ModelUnavailable("端点未响应")), breaker)
    for _ in range(2):
        with pytest.raises(RerankFailed):
            await made.rerank("问", ["甲"], top_n=1)
    with pytest.raises(BreakerOpen):
        breaker.guard()


async def test_an_open_breaker_is_still_a_rerank_failure_not_a_crash() -> None:
    """验证断路器打开时仍以重排失败对外呈现。"""
    breaker = _breaker()
    made = _made(_Adapter(raises=ModelUnavailable("端点未响应")), breaker)
    for _ in range(2):
        with pytest.raises(RerankFailed):
            await made.rerank("问", ["甲"], top_n=1)
    with pytest.raises(RerankFailed):
        await made.rerank("问", ["甲"], top_n=1)


async def test_a_success_clears_the_failures_it_had_counted() -> None:
    """验证成功调用会清零先前累计的失败计数。"""
    breaker = _breaker()
    adapter = _Adapter(raises=ModelUnavailable("端点未响应"))
    made = RemoteReranker(
        adapter=adapter,  # pyright: ignore[reportArgumentType]
        breaker=breaker,
    )
    with pytest.raises(RerankFailed):
        await made.rerank("问", ["甲"], top_n=1)
    adapter.raises = None
    await made.rerank("问", ["甲"], top_n=1)
    adapter.raises = ModelUnavailable("端点未响应")
    with pytest.raises(RerankFailed):
        await made.rerank("问", ["甲"], top_n=1)
    breaker.guard()


def _half_open_breaker() -> CircuitBreaker:
    """创建处于半开状态的测试用断路器。"""
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="test:rerank", failure_threshold=1, reset_after_s=60.0, clock=clock
    )
    breaker.record_failure("t")
    clock.advance(61)
    return breaker


async def test_a_probe_rejected_as_our_fault_is_handed_back() -> None:
    """验证半开探测遭遇调用方错误时释放探测名额。"""
    adapter = _Adapter(raises=ModelRejected("密钥不对"))
    breaker = _half_open_breaker()
    assert breaker.state == "half_open"
    made = _made(adapter, breaker)
    for _ in range(2):
        with pytest.raises(RerankFailed):
            await made.rerank("问", ["甲"], top_n=1)
    assert len(adapter.asked) == 2


async def test_a_probe_that_crashes_is_handed_back() -> None:
    """验证半开探测抛出未预期异常时释放探测名额。"""
    breaker = _half_open_breaker()
    made = _made(_Adapter(raises=RuntimeError("坏了")), breaker)
    with pytest.raises(RuntimeError):
        await made.rerank("问", ["甲"], top_n=1)
    assert breaker.acquire()[0] is True
