"""探一次端点：拿密钥打 `/models`，把结果收成一句话，密钥与地址不出门。

守的是三档最常见的配错各有各的说法（密钥错、地址少了版本段、连不上），
以及应答不是 OpenAI 口径时不许把它读成「通了」。
"""

from http import HTTPStatus

import httpx
import pytest
from websockets.asyncio.server import ServerConnection, serve
from websockets.http11 import Request, Response
from websockets.typing import Subprotocol

from ai_server.apps.llm_providers.services import (
    probe as probe_mod,
)
from ai_server.apps.llm_providers.services import probe_endpoint

BASE_URL = "https://endpoint/compatible-mode/v1"
KEY = "sk-super-secret"


def _transport(
    handler: object,
) -> httpx.MockTransport:
    return httpx.MockTransport(handler)  # pyright: ignore[reportArgumentType]


async def _probe(handler: object) -> tuple[bool, str, list[str]]:
    made = await probe_endpoint(
        base_url=BASE_URL,
        api_key=KEY,
        timeout_s=2.0,
        transport=_transport(handler),
    )
    return made.is_ok, made.message, made.model_names


async def test_a_healthy_endpoint_reports_its_models() -> None:
    seen: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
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
    def handle(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": "x"})

    is_ok, message, _ = await _probe(handle)
    assert is_ok is False
    assert expected in message
    assert KEY not in message
    assert BASE_URL not in message


async def test_a_non_openai_body_is_not_mistaken_for_success() -> None:
    def handle(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"<html>login</html>")

    is_ok, message, _ = await _probe(handle)
    assert is_ok is False
    assert "口径" in message


async def test_an_unreachable_endpoint_says_so() -> None:
    def handle(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    is_ok, message, _ = await _probe(handle)
    assert is_ok is False
    assert "连不上" in message


async def test_a_timeout_says_so() -> None:
    def handle(_request: httpx.Request) -> httpx.Response:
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
    def handle(request: httpx.Request) -> httpx.Response:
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
    def handle(request: httpx.Request) -> httpx.Response:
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
    seen: list[Request] = []

    def authorize(
        connection: ServerConnection, request: Request
    ) -> Response | None:
        seen.append(request)
        if request.headers.get("Authorization") == "Bearer rejected":
            return connection.respond(HTTPStatus.UNAUTHORIZED, "拒绝")
        if request.path == "/recognize/" and key == "redirected":
            response = connection.respond(HTTPStatus.FOUND, "跳转")
            response.headers["Location"] = "/redirected/"
            return response
        return None

    async def handle(connection: ServerConnection) -> None:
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
    def handle(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=payload)

    is_ok, _, names = await _probe(handle)
    assert is_ok is is_expected_ok
    assert names == expected_names


async def test_funasr_probe_reports_timeout_when_handshake_stalls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class StalledConnect:
        async def __aenter__(self) -> object:
            raise TimeoutError("timed out")

        async def __aexit__(self, *args: object) -> None:
            return None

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
