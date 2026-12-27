"""提供受超时与响应体积限制的异步 HTTP JSON 请求能力。"""

import math
from collections.abc import AsyncIterator
from http import HTTPStatus

import httpx
from pydantic import JsonValue, TypeAdapter, ValidationError

from collector_server.apps.collect.drivers.http.errors import (
    HttpAuthenticationRejected,
    HttpConfigurationInvalid,
    HttpRequestFailed,
    HttpResponseInvalid,
)
from collector_server.apps.collect.drivers.http.target import HttpTarget
from collectwire.http import MAX_JSON_DEPTH

TOKEN_RESPONSE_MAX_BYTES = 65_536  # 令牌响应最大字节数
RESPONSE_LIMIT_KEY = "collect_response_max_bytes"  # 响应体预算扩展键
# 通用 JSON 响应校验适配器
_JSON_VALUE_ADAPTER: TypeAdapter[JsonValue] = TypeAdapter(JsonValue)


class BoundedStream(httpx.AsyncByteStream):
    """限制异步响应字节流的最大读取体积。"""

    def __init__(self, stream: httpx.AsyncByteStream, max_bytes: int) -> None:
        """初始化受限异步字节流包装器。

        Args: stream, max_bytes。
        """
        self._stream = stream
        self._max_bytes = max_bytes

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """按字节上限逐块迭代异步响应流。"""
        size_bytes = 0
        async for chunk in self._stream:
            size_bytes += len(chunk)
            if size_bytes > self._max_bytes:
                raise HttpResponseInvalid("HTTP 响应超过大小上限")
            yield chunk

    async def aclose(self) -> None:
        """关闭底层异步响应字节流。"""
        await self._stream.aclose()


async def bound_response(response: httpx.Response) -> None:
    """在读取响应前应用大小与编码约束。

    Args: response。
    """
    response.headers.pop("Set-Cookie", None)
    response.headers.pop("Set-Cookie2", None)
    response.cookies.clear()
    maximum = response.request.extensions.get(RESPONSE_LIMIT_KEY)
    if not isinstance(maximum, int):
        raise HttpResponseInvalid("HTTP 响应缺少大小预算")
    if not _is_identity_encoding(response):
        await response.aclose()
        raise HttpResponseInvalid("HTTP 响应须使用未压缩 JSON")
    if response.is_stream_consumed:
        if len(response.content) > maximum:
            await response.aclose()
            raise HttpResponseInvalid("HTTP 响应超过大小上限")
    else:
        if not isinstance(response.stream, httpx.AsyncByteStream):
            await response.aclose()
            raise HttpResponseInvalid("HTTP 响应不是异步字节流")
        response.stream = BoundedStream(response.stream, maximum)


async def fetch_json(
    client: httpx.AsyncClient,
    target: HttpTarget,
    *,
    max_bytes: int,
    request: httpx.Request,
    auth: httpx.Auth | None = None,
) -> JsonValue:
    """发送请求并读取受限 JSON 响应文档。

    Args: client, target, max_bytes, request, auth。
    """
    request.headers["Host"] = target.host
    request.extensions["sni_hostname"] = target.hostname
    request.extensions[RESPONSE_LIMIT_KEY] = max_bytes
    try:
        response = await client.send(request, auth=auth, stream=True)
        try:
            _check_status(response.status_code)
            if not _is_identity_encoding(response):
                raise HttpResponseInvalid("HTTP 响应须使用未压缩 JSON")
            payload = bytearray()
            async for chunk in response.aiter_bytes(chunk_size=16_384):
                if len(payload) + len(chunk) > max_bytes:
                    raise HttpResponseInvalid("HTTP 响应超过大小上限")
                payload.extend(chunk)
        finally:
            await response.aclose()
        document = _JSON_VALUE_ADAPTER.validate_json(payload)
        _validate_document(document)
        return document
    except (httpx.HTTPError, OSError, TimeoutError) as error:
        raise HttpRequestFailed("HTTP 请求未完成") from error
    except (ValidationError, RecursionError) as error:
        raise HttpResponseInvalid("HTTP 响应不是合法 JSON") from error


def _validate_document(document: JsonValue) -> None:
    """校验 JSON 文档的嵌套深度与数值有限性。

    Args: document。
    """
    pending: list[tuple[JsonValue, int]] = [(document, 0)]
    while pending:
        value, depth = pending.pop()
        if depth > MAX_JSON_DEPTH:
            raise HttpResponseInvalid("HTTP 响应 JSON 超过深度上限")
        if isinstance(value, float) and not math.isfinite(value):
            raise HttpResponseInvalid("HTTP 响应包含非有限数值")
        if isinstance(value, dict):
            pending.extend((child, depth + 1) for child in value.values())
        elif isinstance(value, list):
            pending.extend((child, depth + 1) for child in value)


def _is_identity_encoding(response: httpx.Response) -> bool:
    """判断响应是否采用未压缩传输编码。

    Args: response。
    """
    return (
        response.headers.get("Content-Encoding", "identity").strip().casefold()
        == "identity"
    )


def _check_status(status: int) -> None:
    """按 HTTP 状态码映射并抛出对应驱动异常。

    Args: status。
    """
    if status in (HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN):
        raise HttpAuthenticationRejected("HTTP 认证或上游权限被拒绝")
    if (
        status == HTTPStatus.TOO_MANY_REQUESTS
        or status >= HTTPStatus.INTERNAL_SERVER_ERROR
    ):
        raise HttpRequestFailed(f"HTTP 上游暂时不可用（{status}）")
    if not HTTPStatus.OK <= status < HTTPStatus.MULTIPLE_CHOICES:
        raise HttpConfigurationInvalid(f"HTTP 上游拒绝请求（{status}）")
