"""验证重排 HTTP 客户端的请求构造、鉴权头传递与失败分档契约。"""

import json
from collections.abc import Callable

import httpx
import pytest
from pydantic import SecretStr

from llmcore import (
    ModelRejected,
    ModelUnavailable,
    RerankEndpoint,
)
from llmcore.rerank import DIALECT_JINA, HttpReranker, Reranker, dialect_of


def _endpoint(base_url: str = "https://endpoint/v1") -> RerankEndpoint:
    """构造测试用重排端点配置。

    Args: base_url。
    """
    return RerankEndpoint(
        base_url=base_url,
        api_key=SecretStr("k1"),
        model="rerank-1",
        timeout_s=5.0,
        dialect=DIALECT_JINA,
    )


Handler = Callable[[httpx.Request], httpx.Response]


def _made(
    handler: Handler, *, base_url: str = "https://endpoint/v1"
) -> HttpReranker:
    """构造基于模拟传输层的重排客户端实例。

    Args: handler, base_url。
    """
    return HttpReranker(
        client=httpx.AsyncClient(
            transport=httpx.MockTransport(handler), timeout=5.0
        ),
        endpoint=_endpoint(base_url),
        dialect=dialect_of(DIALECT_JINA),
    )


def _ok(request: httpx.Request) -> httpx.Response:
    """返回标准的重排成功模拟响应。

    Args: request。
    """
    return httpx.Response(
        200,
        json={
            "results": [
                {"index": 0, "relevance_score": 0.1},
                {"index": 1, "relevance_score": 0.9},
            ]
        },
        request=request,
    )


def test_it_satisfies_the_rerank_protocol() -> None:
    """验证重排客户端实现满足重排器协议。"""
    assert isinstance(_made(_ok), Reranker)


async def test_it_posts_to_the_dialect_path_with_the_key_in_the_header() -> (
    None
):
    """验证重排请求发送至方言约定路径并携带鉴权头。"""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求并返回成功响应。

        Args: request。
        """
        seen.append(request)
        return _ok(request)

    made = _made(handler, base_url="https://endpoint/api/v1/")
    ranked = await made.rerank("问", ["甲", "乙"], top_n=2)
    assert [one.index for one in ranked] == [1, 0]
    assert str(seen[0].url) == "https://endpoint/api/v1/rerank"
    assert seen[0].headers["Authorization"] == "Bearer k1"


async def test_top_n_never_exceeds_the_batch() -> None:
    """验证请求中的候选数量上限不超过传入文档条数。"""
    seen: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求体并返回成功响应。

        Args: request。
        """
        seen.append(request.content)
        return _ok(request)

    await _made(handler).rerank("问", ["甲", "乙"], top_n=50)
    sent: dict[str, object] = json.loads(seen[0])
    assert sent["top_n"] == 2
    assert sent["documents"] == ["甲", "乙"]


async def test_an_empty_batch_never_touches_the_endpoint() -> None:
    """验证空文档批次直接返回空列表而不发起网络请求。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言空批次不会触发请求发送。

        Args: request。
        """
        del request
        raise AssertionError("空批不该打端点")

    assert await _made(handler).rerank("问", [], top_n=3) == []


@pytest.mark.parametrize("status", [400, 401, 403, 404, 422])
async def test_our_own_mistakes_never_reach_the_breaker(status: int) -> None:
    """验证客户端错误状态码映射为模型拒绝异常。

    Args: status。
    """

    def handler(request: httpx.Request) -> httpx.Response:
        """返回指定的错误状态码响应。

        Args: request。
        """
        return httpx.Response(status, json={}, request=request)

    with pytest.raises(ModelRejected):
        await _made(handler).rerank("问", ["甲"], top_n=1)


@pytest.mark.parametrize("status", [429, 500, 503])
async def test_downstream_trouble_is_the_retryable_bucket(status: int) -> None:
    """验证下游限流与服务端错误映射为可重试的模型不可用异常。

    Args: status。
    """

    def handler(request: httpx.Request) -> httpx.Response:
        """返回指定的下游故障状态码响应。

        Args: request。
        """
        return httpx.Response(status, json={}, request=request)

    with pytest.raises(ModelUnavailable) as caught:
        await _made(handler).rerank("问", ["甲"], top_n=1)
    assert caught.value.is_retryable is True


async def test_a_timeout_is_downstream_trouble_not_our_mistake() -> None:
    """验证请求超时映射为模型不可用异常。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """模拟读取超时异常。

        Args: request。
        """
        raise httpx.ReadTimeout("慢", request=request)

    with pytest.raises(ModelUnavailable):
        await _made(handler).rerank("问", ["甲"], top_n=1)


async def test_a_broken_connection_is_downstream_trouble() -> None:
    """验证网络连接异常映射为模型不可用异常。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """模拟连接失败异常。

        Args: request。
        """
        raise httpx.ConnectError("连不上", request=request)

    with pytest.raises(ModelUnavailable):
        await _made(handler).rerank("问", ["甲"], top_n=1)


async def test_a_reply_this_dialect_cannot_read_points_at_the_dialect() -> None:
    """验证响应结构与方言不匹配时抛出含方言提示的模型拒绝异常。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回与当前方言不匹配的模拟响应。

        Args: request。
        """
        return httpx.Response(
            200, json={"output": {"results": []}}, request=request
        )

    with pytest.raises(ModelRejected) as caught:
        await _made(handler).rerank("问", ["甲"], top_n=1)
    assert "方言" in caught.value.message


async def test_a_reply_that_is_not_json_is_our_mistake_too() -> None:
    """验证非合法 JSON 的响应映射为模型拒绝异常。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回非 JSON 格式的响应正文。

        Args: request。
        """
        return httpx.Response(200, content=b"<html>502</html>", request=request)

    with pytest.raises(ModelRejected):
        await _made(handler).rerank("问", ["甲"], top_n=1)


def test_the_fixed_endpoint_lane_reports_the_model_it_uses() -> None:
    """验证客户端正确暴露配置的模型名与就绪状态。"""
    made = _made(_ok)
    assert made.model == "rerank-1"
    assert made.is_ready is True
