"""报告 API 有界异步请求：固定 IP、有界解压并保留原 Host 与 TLS 校验。"""

import asyncio
import ipaddress
import socket
import time
import zlib
from collections.abc import Sequence
from dataclasses import dataclass
from http import HTTPStatus
from typing import Protocol
from urllib.parse import unquote, urlsplit

import httpx
from pydantic import JsonValue

from collectwire.http import validate_http_ip
from lib.logging import current_traceparent
from platform_server.apps.report.errors import (
    ReportApiReadFailed,
    ReportInvalid,
)
from platform_server.apps.report.schemas.api_source import (
    ReportApiConnection,
    ReportApiSource,
)

MAX_RESPONSE_BYTES = 2_000_000
REQUEST_TIMEOUT_S = 5.0
TOTAL_TIMEOUT_S = 15.0
MAX_SOURCES = 10
MAX_CONCURRENCY = 4
_IPV4_VERSION = 4


@dataclass(frozen=True)
class ApiRequest:
    """已展开的单次查询。"""

    source: ReportApiSource
    connection: ReportApiConnection
    path: str
    query: dict[str, str]
    body: dict[str, JsonValue] | None


@dataclass(frozen=True)
class ApiResponseMeta:
    """单次接口探测的状态码、耗时与响应体。"""

    status_code: int
    duration_ms: int
    payload: bytes


async def _pinned_urls(endpoint: str) -> list[httpx.URL]:
    parsed = urlsplit(endpoint)
    hostname = parsed.hostname or ""
    try:
        addresses: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = [
            ipaddress.ip_address(hostname)
        ]
    except ValueError:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        records = await asyncio.get_running_loop().getaddrinfo(
            hostname, port, type=socket.SOCK_STREAM
        )
        addresses = [ipaddress.ip_address(record[4][0]) for record in records]
    if not addresses:
        raise ReportApiReadFailed("API 连接未能解析到可用地址")
    for address in addresses:
        validate_http_ip(address)
    # 去重且优先 IPv4，避免容器无 IPv6 路由时命中 AAAA 误报不可达。
    ordered = sorted(
        dict.fromkeys(addresses), key=lambda item: item.version != _IPV4_VERSION
    )
    base = httpx.URL(endpoint)
    return [base.copy_with(host=str(address)) for address in ordered]


class _Decompressor(Protocol):
    @property
    def unconsumed_tail(self) -> bytes: ...
    def decompress(self, data: bytes, /, max_length: int = 0) -> bytes: ...
    def flush(self) -> bytes: ...


def _decompressor(encoding: str) -> _Decompressor | None:
    if encoding in ("", "identity"):
        return None
    if encoding == "gzip":
        return zlib.decompressobj(16 + zlib.MAX_WBITS)
    if encoding == "deflate":
        return zlib.decompressobj()
    raise ReportInvalid("API 响应须使用未压缩或 gzip/deflate JSON")


def _feed_bounded(
    payload: bytearray, decompressor: _Decompressor, chunk: bytes
) -> None:
    remaining = MAX_RESPONSE_BYTES - len(payload)
    try:
        part = decompressor.decompress(chunk, remaining + 1)
    except zlib.error as error:
        raise ReportInvalid("API 压缩响应已损坏，无法解压") from error
    if (
        len(payload) + len(part) > MAX_RESPONSE_BYTES
        or decompressor.unconsumed_tail
    ):
        raise ReportInvalid("API 响应超过 2 MB 上限，请缩小查询范围")
    payload.extend(part)


async def _read_bytes(response: httpx.Response) -> bytes:
    if not HTTPStatus.OK <= response.status_code < HTTPStatus.MULTIPLE_CHOICES:
        raise ReportApiReadFailed(
            f"API 取数失败（HTTP {response.status_code}）"
        )
    encoding = (
        response.headers.get("Content-Encoding", "identity").strip().casefold()
    )
    decompressor = _decompressor(encoding)
    payload = bytearray()
    if decompressor is None or response.is_stream_consumed:
        async for chunk in response.aiter_bytes(chunk_size=16_384):
            if len(payload) + len(chunk) > MAX_RESPONSE_BYTES:
                raise ReportInvalid("API 响应超过 2 MB 上限，请缩小查询范围")
            payload.extend(chunk)
        return bytes(payload)
    async for raw_chunk in response.aiter_raw(chunk_size=16_384):
        _feed_bounded(payload, decompressor, raw_chunk)
    try:
        tail = decompressor.flush()
    except zlib.error as error:
        raise ReportInvalid("API 压缩响应已损坏，无法解压") from error
    if len(payload) + len(tail) > MAX_RESPONSE_BYTES:
        raise ReportInvalid("API 响应超过 2 MB 上限，请缩小查询范围")
    payload.extend(tail)
    return bytes(payload)


def _request_headers(
    connection: ReportApiConnection, original: httpx.URL
) -> dict[str, str]:
    headers = {
        key: value.get_secret_value()
        for key, value in connection.headers.items()
    }
    lowered = {key.casefold() for key in headers}
    headers["Host"] = original.netloc.decode("ascii")
    if "accept" not in lowered:
        headers["Accept"] = "application/json"
    if "accept-encoding" not in lowered:
        headers["Accept-Encoding"] = "gzip, deflate, identity"
    traceparent = current_traceparent()
    if traceparent:
        headers["traceparent"] = traceparent
    return headers


def _assert_safe_expanded_url(
    connection: ReportApiConnection, path: str
) -> str:
    """展开后的路径必须保持在连接声明的路径前缀之内，封堵点段穿越。"""
    decoded = unquote(path)
    if (
        not decoded.startswith("/")
        or decoded.startswith("//")
        or any(char in decoded for char in ("\\", "?", "#"))
        or any(part in {".", ".."} for part in decoded.split("/"))
    ):
        raise ReportInvalid("API 展开路径包含非法跳转或查询片段")
    endpoint = connection.base_url + path
    base = httpx.URL(connection.base_url)
    target = httpx.URL(endpoint)
    base_prefix = base.path.rstrip("/")
    is_within_prefix = not base_prefix or (
        target.path == base_prefix or target.path.startswith(f"{base_prefix}/")
    )
    if (
        target.scheme != base.scheme
        or target.netloc != base.netloc
        or not is_within_prefix
    ):
        raise ReportInvalid("API 路径超出连接允许的路径前缀")
    return endpoint


async def _send_with_fallback(
    client: httpx.AsyncClient, wanted: ApiRequest
) -> tuple[int, bytes]:
    endpoint = _assert_safe_expanded_url(wanted.connection, wanted.path)
    pinned_urls = await _pinned_urls(endpoint)
    original = httpx.URL(endpoint)
    headers = _request_headers(wanted.connection, original)
    sni = original.raw_host.decode("ascii")
    last_error: httpx.ConnectError | None = None
    for pinned in pinned_urls:
        request = httpx.Request(
            wanted.source.method,
            pinned,
            headers=headers,
            params=wanted.query,
            json=wanted.body,
            extensions={"sni_hostname": sni},
        )
        try:
            response = await client.send(request, stream=True)
        except httpx.ConnectError as error:
            last_error = error
            continue
        try:
            return response.status_code, await _read_bytes(response)
        finally:
            await response.aclose()
    if last_error is not None:
        raise last_error
    raise ReportApiReadFailed("API 连接未能解析到可用地址")


async def _fetch_one(
    client: httpx.AsyncClient,
    wanted: ApiRequest,
    semaphore: asyncio.Semaphore,
) -> bytes:
    source_name = wanted.source.name
    try:
        async with semaphore, asyncio.timeout(REQUEST_TIMEOUT_S):
            _, payload = await _send_with_fallback(client, wanted)
            return payload
    except (ReportApiReadFailed, ReportInvalid) as error:
        raise type(error)(
            f"数据来源「{source_name}」：{error.message}"
        ) from None
    except (httpx.TimeoutException, TimeoutError):
        raise ReportApiReadFailed(
            f"数据来源「{source_name}」：API 取数超时，请稍后重试"
        ) from None
    except (httpx.HTTPError, OSError):
        raise ReportApiReadFailed(
            f"数据来源「{source_name}」：API 连接失败，请检查服务状态或连接配置"
        ) from None
    except ValueError:
        raise ReportInvalid(
            f"数据来源「{source_name}」：API 连接目标不符合出站访问规则"
        ) from None


async def fetch_requests(
    requests: Sequence[ApiRequest], transport: httpx.AsyncBaseTransport | None
) -> list[bytes]:
    """受控并发请求，共享整体预算且不重试。Args: requests, transport。"""
    if len(requests) > MAX_SOURCES:
        raise ReportInvalid("报告最多允许 10 个 API 取数请求")
    if not requests:
        return []
    semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
    try:
        async with (
            asyncio.timeout(TOTAL_TIMEOUT_S),
            httpx.AsyncClient(
                timeout=REQUEST_TIMEOUT_S,
                follow_redirects=False,
                trust_env=False,
                transport=transport,
                limits=httpx.Limits(max_keepalive_connections=0),
            ) as client,
        ):
            results = await asyncio.gather(
                *(_fetch_one(client, item, semaphore) for item in requests)
            )
            return list(results)
    except (ReportApiReadFailed, ReportInvalid):
        raise
    except TimeoutError:
        raise ReportApiReadFailed(
            "数据来源「报告」：API 取数总耗时超时，请减少接口数量或缩小查询范围"
        ) from None


async def fetch_single_with_meta(
    wanted: ApiRequest, transport: httpx.AsyncBaseTransport | None = None
) -> ApiResponseMeta:
    """执行单次探测请求并返回状态码、耗时与响应体。Args: wanted, transport。"""
    started = time.monotonic()
    try:
        async with (
            asyncio.timeout(REQUEST_TIMEOUT_S),
            httpx.AsyncClient(
                timeout=REQUEST_TIMEOUT_S,
                follow_redirects=False,
                trust_env=False,
                transport=transport,
                limits=httpx.Limits(max_keepalive_connections=0),
            ) as client,
        ):
            status_code, payload = await _send_with_fallback(client, wanted)
            duration_ms = int((time.monotonic() - started) * 1000)
            return ApiResponseMeta(
                status_code=status_code,
                duration_ms=duration_ms,
                payload=payload,
            )
    except (ReportApiReadFailed, ReportInvalid):
        raise
    except (httpx.TimeoutException, TimeoutError):
        raise ReportApiReadFailed(
            "API 测试请求超时，请检查目标接口响应时间"
        ) from None
    except (httpx.HTTPError, OSError):
        raise ReportApiReadFailed(
            "API 测试连接失败，请检查接口地址与网络连通性"
        ) from None
    except ValueError:
        raise ReportInvalid("API 连接目标不符合出站访问规则") from None
