"""验证各形态模型端点的连通性探测、响应解析与脱敏契约。"""

import asyncio
from http import HTTPStatus
from typing import Any

import httpx
import pytest
from websockets.asyncio.server import ServerConnection, serve
from websockets.http11 import Request, Response
from websockets.typing import Subprotocol

from ai_server.apps.llm_providers.services import (
    probe as probe_mod,
)
from ai_server.apps.llm_providers.services import probe_endpoint

BASE_URL = "https://endpoint/compatible-mode/v1"  # 测试端点地址
KEY = "sk-super-secret"  # 测试 API 密钥


def _transport(
    handler: object,
) -> httpx.MockTransport:
    """将处理函数包装为模拟 HTTP 传输层。

    Args: handler。
    """
    return httpx.MockTransport(handler)  # pyright: ignore[reportArgumentType]


async def _probe(handler: object) -> tuple[bool, str, list[str]]:
    """使用模拟传输层执行一次端点探测并返回结果三元组。

    Args: handler。
    """
    made = await probe_endpoint(
        base_url=BASE_URL,
        api_key=KEY,
        timeout_s=2.0,
        transport=_transport(handler),
    )
    return made.is_ok, made.message, made.model_names


async def test_a_healthy_endpoint_reports_its_models() -> None:
    """验证正常端点返回排序后的模型名并携带鉴权头。"""
    seen: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        """记录请求并返回包含模型列表的响应。

        Args: request。
        """
        seen.append(request)
        return httpx.Response(
            200,
            json={"data": [{"id": "qwen-plus"}, {"id": "qwen-max"}, {}]},
        )

    is_ok, message, names = await _probe(handle)
    assert is_ok is True
    assert names == ["qwen-max", "qwen-plus"]
    assert "2" in message
    assert seen[0].url.path == "/compatible-mode/v1/models"
    assert seen[0].headers["Authorization"] == f"Bearer {KEY}"


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (400, "HTTP 400"),
        (302, "重定向"),
        (401, "密钥"),
        (403, "密钥"),
        (404, "/models"),
        (500, "500"),
    ],
    ids=[
        "bad-request",
        "redirect",
        "unauthorized",
        "forbidden",
        "not-found",
        "server-error",
    ],
)
async def test_each_failure_status_gets_its_own_words(
    status: int, expected: str
) -> None:
    """验证不同 HTTP 错误状态码返回对应提示且不泄露密钥与地址。

    Args: status, expected。
    """

    def handle(_request: httpx.Request) -> httpx.Response:
        """返回指定错误状态码的响应。

        Args: _request。
        """
        return httpx.Response(status, json={"error": "x"})

    is_ok, message, _ = await _probe(handle)
    assert is_ok is False
    assert expected in message
    assert KEY not in message
    assert BASE_URL not in message


async def test_a_non_openai_body_is_not_mistaken_for_success() -> None:
    """验证非 OpenAI 口径响应不被判定为探测成功。"""

    def handle(_request: httpx.Request) -> httpx.Response:
        """返回 HTML 内容响应。

        Args: _request。
        """
        return httpx.Response(200, content=b"<html>login</html>")

    is_ok, message, _ = await _probe(handle)
    assert is_ok is False
    assert "口径" in message


async def test_an_unreachable_endpoint_says_so() -> None:
    """验证连接失败返回不可达提示。"""

    def handle(_request: httpx.Request) -> httpx.Response:
        """模拟连接错误。

        Args: _request。
        """
        raise httpx.ConnectError("refused")

    is_ok, message, _ = await _probe(handle)
    assert is_ok is False
    assert "连不上" in message


async def test_a_timeout_says_so() -> None:
    """验证读取超时返回超时提示。"""

    def handle(_request: httpx.Request) -> httpx.Response:
        """模拟读取超时错误。

        Args: _request。
        """
        raise httpx.ReadTimeout("slow")

    is_ok, message, _ = await _probe(handle)
    assert is_ok is False
    assert "超时" in message


@pytest.mark.parametrize(
    ("body", "is_ready"),
    [
        (b'{"status":"healthy"}', True),
        (b"login", False),
        (b'{"status":"loading"}', False),
    ],
)
async def test_mineru_probes_deployment_health(
    body: bytes, is_ready: bool
) -> None:
    """验证 MinerU 探测调用健康检查路径并依据响应体判断就绪态。

    Args: body, is_ready。
    """

    def handle(request: httpx.Request) -> httpx.Response:
        """校验健康检查请求并返回指定响应体。

        Args: request。
        """
        assert request.url.path == "/mineru/deployments/example/health"
        assert request.headers["Authorization"] == f"Bearer {KEY}"
        return httpx.Response(200, content=body)

    result = await probe_endpoint(
        kind="mineru",
        base_url="https://host/mineru/deployments/example/",
        api_key=KEY,
        timeout_s=2,
        transport=httpx.MockTransport(handle),
    )
    assert result.is_ok is is_ready
    assert result.model_names == []


async def test_mineru_probe_places_model_after_the_health_path() -> None:
    """验证 MinerU 探测在追加健康检查路径后保留查询参数。"""

    def handle(request: httpx.Request) -> httpx.Response:
        """校验路径与查询参数并返回健康响应。

        Args: request。
        """
        assert request.url.path == "/v1/documents/health"
        assert request.url.params == httpx.QueryParams({"model": "mineru"})
        return httpx.Response(200, json={"status": "healthy"})

    result = await probe_endpoint(
        kind="mineru",
        base_url="https://host/v1/documents?model=mineru",
        api_key=KEY,
        timeout_s=2,
        transport=httpx.MockTransport(handle),
    )
    assert result.is_ok


@pytest.mark.parametrize("key", ["", KEY, "rejected", "redirected"])
async def test_funasr_probes_the_exact_path_with_optional_bearer(
    key: str,
) -> None:
    """验证 FunASR 探测请求精确路径、可选鉴权头并脱敏结果消息。

    Args: key。
    """
    seen: list[Request] = []

    def authorize(
        connection: ServerConnection, request: Request
    ) -> Response | None:
        """记录握手请求并按测试场景返回拒绝或重定向。

        Args: connection, request。
        """
        seen.append(request)
        if request.headers.get("Authorization") == "Bearer rejected":
            return connection.respond(HTTPStatus.UNAUTHORIZED, "拒绝")
        if request.path == "/recognize/" and key == "redirected":
            response = connection.respond(HTTPStatus.FOUND, "跳转")
            response.headers["Location"] = "/redirected/"
            return response
        return None

    async def handle(connection: ServerConnection) -> None:
        """保持连接直至客户端关闭。

        Args: connection。
        """
        await connection.wait_closed()

    async with serve(
        handle,
        "127.0.0.1",
        0,
        process_request=authorize,
        subprotocols=[Subprotocol("binary")],
    ) as server:
        port = server.sockets[0].getsockname()[1]
        url = f"ws://127.0.0.1:{port}/recognize/"
        result = await probe_endpoint(
            kind="funasr",
            base_url=url,
            api_key=key,
            timeout_s=2,
        )

    assert result.is_ok is (key in ("", KEY))
    assert result.model_names == []
    assert KEY not in result.message
    assert url not in result.message
    [request] = seen
    assert request.path == "/recognize/"
    assert request.headers.get("Authorization") == (
        f"Bearer {key}" if key else None
    )


@pytest.mark.parametrize(
    ("payload", "is_expected_ok", "expected_names"),
    [
        (["not-a-dict"], False, []),
        ({"data": "not-a-list"}, False, []),
        ({"data": ["skip-non-dict", {"id": "m-1"}]}, True, ["m-1"]),
    ],
    ids=["list-root", "non-list-data", "mixed-rows"],
)
async def test_models_payload_validates_root_list_and_entry_shapes(
    payload: object, is_expected_ok: bool, expected_names: list[str]
) -> None:
    """验证模型列表响应对根结构、列表类型和条目形状的容错校验。

    Args: payload, is_expected_ok, expected_names。
    """

    def handle(_request: httpx.Request) -> httpx.Response:
        """返回指定结构的模型列表 JSON 响应。

        Args: _request。
        """
        return httpx.Response(200, json=payload)

    is_ok, _, names = await _probe(handle)
    assert is_ok is is_expected_ok
    assert names == expected_names


async def test_funasr_probe_reports_timeout_when_handshake_stalls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 FunASR 握手超时时探测返回超时提示。

    Args: monkeypatch。
    """

    class StalledConnect:
        """模拟握手时超时的异步上下文管理器。"""

        async def __aenter__(self) -> object:
            """进入上下文时抛出超时异常。"""
            raise TimeoutError("timed out")

        async def __aexit__(self, *args: object) -> None:
            """退出上下文时不做额外处理。

            Args: args。
            """
            return None  # noqa: RET501

    monkeypatch.setattr(
        probe_mod, "funasr_connection", lambda *_a, **_k: StalledConnect()
    )
    result = await probe_endpoint(
        kind="funasr",
        base_url="ws://127.0.0.1:10095",
        api_key="",
        timeout_s=0.1,
    )
    assert result.is_ok is False
    assert "超时" in result.message


async def test_probe_skips_url_validation_when_already_validated(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证调用方声明已校验地址时探测不再重复执行地址校验。

    Args: monkeypatch。
    """
    calls = 0

    def spy_validate(_kind: str, _url: str) -> None:
        """记录地址校验调用次数。Args: _kind, _url。"""
        nonlocal calls
        calls += 1

    monkeypatch.setattr(probe_mod, "validate_provider_url", spy_validate)
    result = await probe_endpoint(
        base_url=BASE_URL,
        api_key=KEY,
        timeout_s=2.0,
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json={"data": [{"id": "m1"}]})
        ),
        is_url_validated=True,
    )
    assert result.is_ok is True
    assert calls == 0


async def test_resolve_allowed_skips_dns_for_ip_literals_and_blocks_bad_dns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证出站解析对 IP 字面量直接放行且拦截解析至云元数据的域名。

    Args: monkeypatch。
    """
    lookups: list[str] = []

    async def fake_getaddrinfo(
        host: str, _port: int, **_kwargs: Any
    ) -> list[tuple[Any, ...]]:
        """记录域名解析并返回模拟解析结果。Args: host, _port, _kwargs。"""
        lookups.append(host)
        if host == "metadata.evil.test":
            return [(0, 0, 0, "", ("169.254.169.254", 80))]
        return [(0, 0, 0, "", ("93.184.216.34", 443))]

    loop = asyncio.get_running_loop()
    monkeypatch.setattr(loop, "getaddrinfo", fake_getaddrinfo)
    assert await probe_mod._resolve_allowed("https://192.168.1.20/v1") is None
    assert lookups == []

    assert (
        await probe_mod._resolve_allowed("https://api.example.com/v1") is None
    )
    blocked = await probe_mod._resolve_allowed("http://metadata.evil.test/v1")
    assert blocked is not None
    assert "禁止访问" in blocked
