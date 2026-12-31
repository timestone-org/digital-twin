"""验证平台客户端的认证头透传、链路追踪与错误处理契约。"""

from collections.abc import Callable

import httpx
import pytest

from ai_assistant.upstream import PlatformClient, PlatformUnavailable

HEADERS = {  # 测试用认证请求头
    "X-Auth-User-Id": "01a03634-71b9-7038-880a-ce129b09b7d1",
    "X-Auth-Sig": "abc123",
    "X-Auth-Permissions": "Zm9v",
}

Handler = Callable[[httpx.Request], httpx.Response]


def _client(handler: Handler) -> PlatformClient:
    """构造绑定测试传输处理器的平台客户端。

    Args: handler。
    """
    client = PlatformClient(base_url="http://platform.test", timeout_s=5)
    client.use_transport(httpx.MockTransport(handler))
    return client


def _page(items: list[object]) -> httpx.Response:
    """构造包含指定记录列表的分页响应。

    Args: items。
    """
    return httpx.Response(
        200,
        json={
            "code": 0,
            "message": "ok",
            "trace_id": "t",
            "data": {
                "items": items,
                "page": 1,
                "size": 200,
                "total": len(items),
            },
        },
    )


async def test_sources_come_back_as_a_list() -> None:
    """验证数据源列表接口返回解析后的记录列表。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回包含单条数据源的分页响应。

        Args: _request。
        """
        return _page([{"id": "s1", "code": "a", "name": "一号机"}])

    got = await _client(handler).list_sources(HEADERS)
    assert len(got) == 1


async def test_the_identity_headers_go_through_verbatim() -> None:
    """验证认证身份请求头按原始值透传至平台。"""
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求头并返回空分页响应。

        Args: request。
        """
        seen.update(request.headers)
        return _page([])

    await _client(handler).list_sources(HEADERS)
    for name, value in HEADERS.items():
        assert seen[name.lower()] == value


async def test_every_call_carries_a_traceparent() -> None:
    """验证平台请求携带 traceparent 链路追踪头。"""
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求头并返回空分页响应。

        Args: request。
        """
        seen.update(request.headers)
        return _page([])

    await _client(handler).list_sources(HEADERS)
    assert seen.get("traceparent")


async def test_exact_point_lookup_also_keeps_the_legacy_keyword() -> None:
    """验证精确查点请求同时携带 code、q 与 source_id 参数。"""
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录查询参数并返回空分页响应。

        Args: request。
        """
        seen.update(dict(request.url.params))
        return _page([])

    await _client(handler).find_point(HEADERS, source_id="s1", code="温度")
    assert seen["code"] == "温度"
    assert seen["q"] == "温度"
    assert seen["source_id"] == "s1"


async def test_an_upstream_error_is_reported_not_swallowed() -> None:
    """验证平台返回错误状态码时抛出异常并包含状态信息。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回 503 服务不可用响应。

        Args: _request。
        """
        return httpx.Response(503, json={"code": 50001, "message": "挂了"})

    with pytest.raises(PlatformUnavailable) as error:
        await _client(handler).list_sources(HEADERS)
    assert "503" in str(error.value)


async def test_a_malformed_envelope_is_reported() -> None:
    """验证平台返回非 JSON 信封响应时抛出不可用异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回 HTML 错误页响应。

        Args: _request。
        """
        return httpx.Response(200, text="<html>反代挂了</html>")

    with pytest.raises(PlatformUnavailable):
        await _client(handler).list_sources(HEADERS)


async def test_the_failure_reason_never_leaks_the_endpoint() -> None:
    """验证异常消息不会暴露上游服务地址。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回 500 错误响应。

        Args: _request。
        """
        return httpx.Response(500, json={"code": 1, "message": "x"})

    with pytest.raises(PlatformUnavailable) as error:
        await _client(handler).list_sources(HEADERS)
    assert "platform.test" not in str(error.value)


async def test_validating_a_dashboard_posts_to_the_verb_endpoint() -> None:
    """验证大屏校验调用正确的动作端点并返回校验结果。"""
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求方法与路径并返回校验通过响应。

        Args: request。
        """
        seen.append(f"{request.method} {request.url.path}")
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {"is_valid": True, "issues": []},
            },
        )

    got = await _client(handler).validate_dashboard(HEADERS, "d1")
    assert seen == ["POST /api/v1/platform/dashboards/d1:validate"]
    assert got == {"is_valid": True, "issues": []}


async def test_the_pool_is_rebuilt_after_it_is_closed() -> None:
    """验证客户端重复关闭安全且关闭后可再次发起请求。"""
    calls: list[int] = []

    def handler(_request: httpx.Request) -> httpx.Response:
        """记录调用次数并返回空分页响应。

        Args: _request。
        """
        calls.append(1)
        return _page([])

    client = _client(handler)
    await client.list_sources(HEADERS)
    await client.close()
    await client.close()
    await client.list_sources(HEADERS)
    assert len(calls) == 2


async def test_a_timeout_says_so_plainly() -> None:
    """验证请求超时时抛出包含超时语义的不可用异常。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """模拟读取超时异常。

        Args: request。
        """
        raise httpx.ReadTimeout("timed out", request=request)

    with pytest.raises(PlatformUnavailable) as error:
        await _client(handler).list_sources(HEADERS)
    assert "超时" in str(error.value)


async def test_a_body_that_is_not_a_page_reads_as_empty_not_a_crash() -> None:
    """验证响应数据非分页对象时返回空列表而非报错。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回 data 为列表的响应。

        Args: _request。
        """
        return httpx.Response(
            200,
            json={"code": 0, "message": "ok", "trace_id": "t", "data": []},
        )

    assert await _client(handler).list_sources(HEADERS) == []


async def test_a_page_without_items_reads_as_empty() -> None:
    """验证分页对象缺少 items 字段时返回空列表。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回缺少 items 字段的分页响应。

        Args: _request。
        """
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {"page": 1, "size": 200, "total": 0},
            },
        )

    assert await _client(handler).list_sources(HEADERS) == []


async def test_partial_exact_search_cannot_claim_the_point_is_missing() -> None:
    """验证精确查点结果未覆盖全部总数时抛出未完成异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回总数大于当前页的不完整查点响应。

        Args: _request。
        """
        return httpx.Response(
            200, json={"data": {"items": [{"code": "similar"}], "total": 9000}}
        )

    client = _client(handler)
    try:
        with pytest.raises(PlatformUnavailable, match="未完成"):
            await client.find_point(
                HEADERS, source_id="test-source", code="needle"
            )
    finally:
        await client.close()
