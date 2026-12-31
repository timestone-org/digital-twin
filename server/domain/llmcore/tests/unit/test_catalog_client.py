"""验证模型目录客户端的请求鉴权、失败收敛与缓存刷新契约。"""

import asyncio
import json
from typing import Any

import httpx
import pytest

from llmcore import (
    CATALOG_PATH,
    CatalogCache,
    CatalogClient,
    CatalogUnavailable,
)

KEY = "k" * 32  # 测试服务密钥


def _body(version: str = "v1") -> dict[str, Any]:
    """构造测试用的目录接口成功响应体。

    Args: version。
    """
    return {
        "code": 0,
        "message": "ok",
        "trace_id": "t",
        "data": {
            "version": version,
            "providers": [
                {
                    "id": "p1",
                    "name": "百炼",
                    "base_url": "https://endpoint/v1",
                    "api_key": "sk-secret",
                    "is_enabled": True,
                    "models": [{"name": "chat-1", "kind": "chat"}],
                }
            ],
            "assignments": [
                {
                    "purpose": "a.chat",
                    "provider_id": "p1",
                    "model_name": "chat-1",
                }
            ],
        },
    }


class _Upstream:
    """记录请求并按预设序列返回应答的测试上游。"""

    def __init__(self, *responses: httpx.Response | Exception) -> None:
        """初始化预设响应序列。

        Args: responses。
        """
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        """记录请求并返回下一个预设响应或异常。

        Args: request。
        """
        self.requests.append(request)
        answer = (
            self.responses.pop(0)
            if len(self.responses) > 1
            else (self.responses[0])
        )
        if isinstance(answer, Exception):
            raise answer
        return answer

    def transport(self) -> httpx.MockTransport:
        """构造绑定到当前测试上游的模拟传输层。"""
        return httpx.MockTransport(self.handle)


def _client(upstream: _Upstream) -> CatalogClient:
    """构造使用测试上游传输层的目录客户端。

    Args: upstream。
    """
    made = CatalogClient(
        base_url="http://platform", service_key=KEY, timeout_s=2.0
    )
    made.use_transport(upstream.transport())
    return made


class _Clock:
    """提供可手动推进时间的测试时钟。"""

    def __init__(self) -> None:
        """初始化起始时间戳。"""
        self.now = 1000.0

    def __call__(self) -> float:
        """返回当前测试时间戳。"""
        return self.now


async def test_fetch_sends_the_service_key_to_the_catalog_path() -> None:
    """验证拉取目录时携带服务密钥并请求规定路径。"""
    upstream = _Upstream(httpx.Response(200, json=_body()))
    catalog = await _client(upstream).fetch()
    request = upstream.requests[0]
    assert request.url.path == CATALOG_PATH
    assert request.headers["X-Service-Key"] == KEY
    assert catalog.version == "v1"
    assert catalog.resolve("a.chat") is not None


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(401, json={"code": 40100, "message": "x"}),
        httpx.Response(200, content=b"not json"),
        httpx.Response(200, json={"code": 0, "data": "wrong shape"}),
        httpx.ConnectError("refused"),
    ],
    ids=["rejected", "not-json", "malformed", "unreachable"],
)
async def test_any_failure_is_one_named_error(
    answer: httpx.Response | Exception,
) -> None:
    """验证各类上游异常统一收敛为目录不可用异常。

    Args: answer。
    """
    with pytest.raises(CatalogUnavailable):
        await _client(_Upstream(answer)).fetch()


async def test_the_cache_pulls_once_within_the_ttl() -> None:
    """验证缓存有效期内重复刷新仅请求一次上游。"""
    upstream = _Upstream(httpx.Response(200, json=_body()))
    clock = _Clock()
    cache = CatalogCache(_client(upstream), ttl_s=10.0, clock=clock)
    assert cache.snapshot().is_empty
    await cache.refresh()
    await cache.refresh()
    assert len(upstream.requests) == 1
    clock.now += 10.0
    await cache.refresh()
    assert len(upstream.requests) == 2


async def test_force_ignores_the_ttl() -> None:
    """验证强制刷新会绕过缓存有效期重新请求上游。"""
    upstream = _Upstream(httpx.Response(200, json=_body()))
    cache = CatalogCache(_client(upstream), ttl_s=10.0, clock=_Clock())
    await cache.refresh()
    await cache.refresh(is_forced=True)
    assert len(upstream.requests) == 2


async def test_a_failed_pull_keeps_the_stale_catalog() -> None:
    """验证刷新失败时保留原有目录快照且不再标记过期。"""
    upstream = _Upstream(
        httpx.Response(200, json=_body()), httpx.ConnectError("down")
    )
    clock = _Clock()
    cache = CatalogCache(_client(upstream), ttl_s=10.0, clock=clock)
    await cache.refresh()
    clock.now += 10.0
    got = await cache.refresh()
    assert got.resolve("a.chat") is not None
    assert cache.is_stale is False


async def test_concurrent_refreshes_hit_the_platform_once() -> None:
    """验证并发刷新请求只向上游发起一次拉取。"""
    upstream = _Upstream(httpx.Response(200, json=_body()))
    cache = CatalogCache(_client(upstream), ttl_s=10.0, clock=_Clock())
    await asyncio.gather(*(cache.refresh() for _ in range(5)))
    assert len(upstream.requests) == 1


async def test_the_secret_never_leaks_into_the_version() -> None:
    """验证目录版本信息不包含上游密钥原文。"""
    upstream = _Upstream(httpx.Response(200, json=_body("abc")))
    cache = CatalogCache(_client(upstream), ttl_s=10.0, clock=_Clock())
    got = await cache.refresh()
    assert "sk-secret" not in json.dumps(got.version)


async def test_confirmation_requires_a_successful_fetch() -> None:
    """验证确认当前目录要求成功拉取且失败时保留旧快照。"""
    upstream = _Upstream(
        httpx.Response(200, json=_body()),
        httpx.Response(503),
        httpx.Response(200, json=_body("v2")),
    )
    cache = CatalogCache(_client(upstream), ttl_s=30.0)
    assert (await cache.confirm_current()).version == "v1"
    with pytest.raises(CatalogUnavailable):
        await cache.confirm_current()
    assert cache.snapshot().version == "v1"
    assert (await cache.confirm_current()).version == "v2"


async def test_client_reuses_http_client_and_closes_idempotently() -> None:
    """验证目录客户端跨多次拉取复用连接池且关闭操作幂等。"""
    upstream = _Upstream(httpx.Response(200, json=_body()))
    client = _client(upstream)
    await client.aclose()
    await client.fetch()
    first_http = client._http
    assert first_http is not None
    await client.fetch()
    assert client._http is first_http

    cache = CatalogCache(client, ttl_s=10.0)
    await cache.aclose()
    assert first_http.is_closed
    assert client._http is None
    await cache.aclose()

    client.use_transport(upstream.transport())
    await client.fetch()
    assert client._http is not None
    assert client._http is not first_http
    await client.aclose()
