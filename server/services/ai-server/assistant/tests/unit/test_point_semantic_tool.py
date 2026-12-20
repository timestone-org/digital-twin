"""辅助配置点位工具复用平台语义排序、权限与降级状态。"""

from collections.abc import Callable

import httpx
import pytest

from ai_assistant.apps.chat.services.tools.providers.server import ServerTools
from ai_assistant.upstream import PlatformClient, PlatformUnavailable

# 测试用认证请求头
HEADERS = {"X-Auth-User-Id": "user", "X-Auth-Sig": "signature"}


def match(code: str, score: float) -> dict[str, object]:
    """构造模拟语义匹配点位项。

    Args: code, score。
    """
    return {
        "id": code,
        "node_key": f"source:{code}",
        "code": code,
        "name": "动力储罐测温",
        "description": "热回收蓄水罐的测温探头",
        "source_id": "source",
        "source_name": "能源站",
        "source_protocol": "modbus_tcp",
        "unit": "℃",
        "is_enabled": True,
        "is_exact": False,
        "score": score,
    }


def tools_for(
    handler: Callable[[httpx.Request], httpx.Response],
) -> ServerTools:
    """构造绑定模拟传输处理器的服务端工具集。

    Args: handler。
    """
    client = PlatformClient(base_url="http://platform.test", timeout_s=5)
    client.use_transport(httpx.MockTransport(handler))
    return ServerTools(platform=client, headers=HEADERS)


def response(data: object) -> httpx.Response:
    """构造平台统一成功响应信封。

    Args: data。
    """
    return httpx.Response(
        200, json={"code": 0, "message": "ok", "trace_id": "t", "data": data}
    )


async def test_semantic_search_keeps_platform_ranking() -> None:
    """验证语义搜索保留平台返回排序并透传认证与追踪头。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """校验语义搜索请求参数并返回有序匹配项。

        Args: request。
        """
        assert request.url.path == "/api/v1/platform/collect-point-matches"
        assert dict(request.url.params) == {
            "q": "余热回收水箱温度",
            "source_id": "source",
            "limit": "6",
        }
        for key, value in HEADERS.items():
            assert request.headers[key] == value
        assert request.headers["traceparent"]
        assert request.extensions["timeout"]["read"] == 15
        return response(
            {
                "items": [match("z", 0.9), match("a", 0.8)],
                "mode": "hybrid",
                "pending_count": 0,
                "note": None,
            }
        )

    got = await tools_for(handler)(
        "points.search",
        {"keyword": "  余热回收水箱温度  ", "source_id": "source"},
    )
    assert [point["code"] for point in got["points"]] == ["z", "a"]
    assert got["points"][0]["description"] == "热回收蓄水罐的测温探头"
    assert got["points"][0]["source_name"] == "能源站"
    assert got["points"][0]["source_protocol"] == "modbus_tcp"
    assert got["mode"] == "hybrid"


@pytest.mark.parametrize(
    ("mode", "pending", "note"),
    [
        ("keyword", 2, "语义检索暂不可用，本次仅按关键词查找"),
        ("hybrid", 2, "有2个点位正在等待语义索引"),
    ],
)
async def test_search_preserves_degraded_and_pending_state(
    mode: str, pending: int, note: str
) -> None:
    """验证检索结果完整保留降级模式、待索引数与说明文案。

    Args: mode, pending, note。
    """

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回携带指定降级与待索引状态的空结果。

        Args: _request。
        """
        return response(
            {"items": [], "mode": mode, "pending_count": pending, "note": note}
        )

    got = await tools_for(handler)("points.search", {"keyword": "温度"})
    assert got["points"] == []
    assert got["mode"] == mode
    assert got["pending_count"] == pending
    assert got["note"] == note


@pytest.mark.parametrize(
    ("limit", "expected"),
    [(1, "1"), (12, "12"), (50, "12"), (0, "6"), (True, "6")],
)
async def test_search_limit_respects_platform_bounds(
    limit: object, expected: str
) -> None:
    """验证检索数量参数会被规整到平台允许范围内。

    Args: limit, expected。
    """

    def handler(request: httpx.Request) -> httpx.Response:
        """校验规整后的 limit 参数并返回空结果。

        Args: request。
        """
        assert request.url.params["limit"] == expected
        assert "source_id" not in request.url.params
        return response({"items": [], "mode": "hybrid", "pending_count": 0})

    await tools_for(handler)(
        "points.search", {"keyword": "温度", "limit": limit}
    )


@pytest.mark.parametrize(
    "data",
    [{"items": []}, {"items": [{}], "mode": "hybrid", "pending_count": 0}],
)
async def test_malformed_semantic_results_fail_instead_of_appearing_empty(
    data: object,
) -> None:
    """验证平台返回畸形语义结果时抛出异常而非伪装为空结果。

    Args: data。
    """
    with pytest.raises(PlatformUnavailable):
        await tools_for(lambda _: response(data))(
            "points.search", {"keyword": "温度"}
        )


@pytest.mark.parametrize("status", [403, 503])
async def test_search_http_failure_is_not_an_empty_result(status: int) -> None:
    """验证语义搜索收到错误 HTTP 状态码时抛出异常。

    Args: status。
    """
    with pytest.raises(PlatformUnavailable):
        await tools_for(lambda _: httpx.Response(status))(
            "points.search", {"keyword": "温度"}
        )


async def test_search_timeout_is_not_retried() -> None:
    """验证语义搜索超时后直接报错且不重复请求。"""
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求路径并模拟读取超时。

        Args: request。
        """
        seen.append(request.url.path)
        raise httpx.ReadTimeout("timeout", request=request)

    with pytest.raises(PlatformUnavailable):
        await tools_for(handler)("points.search", {"keyword": "温度"})
    assert seen == ["/api/v1/platform/collect-point-matches"]


async def test_long_query_is_rejected_before_request() -> None:
    """验证超长查询词在发出上游请求前即被拒绝。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """若收到上游请求则立即触发测试失败。

        Args: _request。
        """
        pytest.fail("超长输入不应请求上游")

    with pytest.raises(ValueError, match="300"):
        await tools_for(handler)("points.search", {"keyword": "温" * 301})


@pytest.mark.parametrize("protocol", ["http", "modbus_tcp", "opcua", "s7"])
async def test_search_decodes_all_supported_source_protocols(
    protocol: str,
) -> None:
    """验证所有受支持的数据源协议均可被正确解码透传。

    Args: protocol。
    """

    def handler(request: httpx.Request) -> httpx.Response:
        """返回携带指定数据源协议的匹配结果。

        Args: request。
        """
        assert request.url.path == "/api/v1/platform/collect-point-matches"
        for key, value in HEADERS.items():
            assert request.headers[key] == value
        point = match("temperature", 0.9)
        point["source_protocol"] = protocol
        return response(
            {"items": [point], "mode": "hybrid", "pending_count": 0}
        )

    got = await tools_for(handler)("points.search", {"keyword": "温度"})
    assert got["points"][0]["source_protocol"] == protocol
    assert got["points"][0]["node_key"] == "source:temperature"


@pytest.mark.parametrize("protocol", ["mqtt", "bacnet", None, True])
async def test_search_rejects_unknown_source_protocols(
    protocol: object,
) -> None:
    """验证未知或非法数据源协议会触发格式错误异常。

    Args: protocol。
    """
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求路径并返回携带非法协议的响应。

        Args: request。
        """
        seen.append(request.url.path)
        point = match("temperature", 0.9)
        point["source_protocol"] = protocol
        return response(
            {"items": [point], "mode": "hybrid", "pending_count": 0}
        )

    with pytest.raises(PlatformUnavailable, match="格式不正确"):
        await tools_for(handler)("points.search", {"keyword": "温度"})
    assert seen == ["/api/v1/platform/collect-point-matches"]
