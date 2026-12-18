"""按供应商形态探测 HTTP 或 WebSocket 端点。"""

import asyncio
import ipaddress
import socket
from dataclasses import dataclass, field
from typing import Any, cast
from urllib.parse import urlsplit

import httpx
from pydantic import SecretStr
from websockets.exceptions import WebSocketException

from ai_server.apps.llm_providers.enums import (
    PROVIDER_KIND_FUNASR,
    PROVIDER_KIND_MINERU,
    PROVIDER_KIND_OPENAI_COMPAT,
)
from ai_server.apps.llm_providers.rules import (
    is_forbidden_outbound_ip,
    validate_provider_url,
)
from lib.logging import get_logger
from llmcore.funasr import funasr_connection

_logger = get_logger("platform.llm_providers.probe")

MODELS_PATH = "/models"
# 端点自报的清单最多带回多少条；界面拿它做一键登记，几百条也没人挑得过来
MAX_LISTED_MODELS = 200
HTTP_BAD_REQUEST = 400
HTTP_UNAUTHORIZED = 401
HTTP_FORBIDDEN = 403
HTTP_NOT_FOUND = 404


@dataclass(frozen=True)
class ProbeResult:
    """一次探测的结果。"""

    is_ok: bool
    message: str
    model_names: list[str] = field(default_factory=list[str])


async def _resolve_allowed(url: str) -> str | None:
    """真实网络探测前解析 DNS 并阻断云元数据/链路本地/非单播 IP。Args: url。"""
    parsed = urlsplit(url)
    hostname = parsed.hostname or ""
    default_ports = {"http": 80, "https": 443, "ws": 80, "wss": 443}
    port = parsed.port or default_ports.get(parsed.scheme.casefold(), 80)
    try:
        literal = ipaddress.ip_address(hostname)
    except ValueError:
        try:
            records = await asyncio.get_running_loop().getaddrinfo(
                hostname, port, type=socket.SOCK_STREAM
            )
        except OSError:
            return None
        for record in records:
            address = ipaddress.ip_address(record[4][0])
            if is_forbidden_outbound_ip(address):
                return "端点地址解析结果指向禁止访问的目标"
        return None
    if is_forbidden_outbound_ip(literal):
        return "端点地址禁止指向云元数据、链路本地或非单播地址"
    return None


async def probe_endpoint(
    *,
    base_url: str,
    api_key: str,
    timeout_s: float,
    kind: str = PROVIDER_KIND_OPENAI_COMPAT,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ProbeResult:
    """检查端点连接。

    Args: base_url, api_key, timeout_s, transport（只给用例换传输层用）。
    """
    url_error = validate_provider_url(kind, base_url)
    if url_error is not None:
        return ProbeResult(is_ok=False, message=url_error)
    if transport is None:
        dns_error = await _resolve_allowed(base_url)
        if dns_error is not None:
            return ProbeResult(is_ok=False, message=dns_error)
    if kind == PROVIDER_KIND_FUNASR:
        return await _probe_funasr(base_url, api_key, timeout_s=timeout_s)
    path = "/health" if kind == PROVIDER_KIND_MINERU else MODELS_PATH
    try:
        async with httpx.AsyncClient(
            timeout=timeout_s,
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        ) as client:
            response = await client.get(
                _probe_url(base_url, path),
                headers={"Authorization": f"Bearer {api_key}"},
            )
    except httpx.TimeoutException:
        return ProbeResult(is_ok=False, message="端点超时没有响应")
    except (httpx.HTTPError, httpx.InvalidURL) as error:
        _logger.info(
            "llm_probe_unreachable",
            "模型端点连不上",
            error_type=type(error).__name__,
        )
        return ProbeResult(is_ok=False, message="端点连不上，检查地址与网络")
    return _read(response, path)


def _probe_url(base_url: str, path: str) -> str | httpx.URL:
    """为解析网关保留模型选择参数。Args: base_url, path。"""
    if path != "/health":
        return f"{base_url.rstrip('/')}{path}"
    endpoint = httpx.URL(base_url)
    return endpoint.copy_with(path=endpoint.path.rstrip("/") + path)


async def _probe_funasr(
    url: str, api_key: str, *, timeout_s: float
) -> ProbeResult:
    """执行一次 WebSocket 握手。Args: url, api_key, timeout_s。"""
    try:
        async with (
            asyncio.timeout(timeout_s),
            funasr_connection(url, SecretStr(api_key), timeout_s=timeout_s),
        ):
            return ProbeResult(is_ok=True, message="FunASR WebSocket 握手成功")
    except TimeoutError:
        return ProbeResult(is_ok=False, message="FunASR WebSocket 连接超时")
    except (OSError, WebSocketException):
        return ProbeResult(
            is_ok=False, message="FunASR 握手失败，请检查地址、网络和密钥"
        )


def _read(response: httpx.Response, path: str) -> ProbeResult:
    """把上游的应答收成一句话。

    Args: response。
    """
    status = response.status_code
    # ⚠ httpx 默认不跟重定向：多半是登录页或少了版本段，别报成「口径不对」
    if response.is_redirect:
        return ProbeResult(
            is_ok=False,
            message="端点重定向了（多半是登录页或少了 /v1），检查地址",
        )
    if status in (HTTP_UNAUTHORIZED, HTTP_FORBIDDEN):
        return ProbeResult(is_ok=False, message="端点拒绝了这把密钥")
    if status == HTTP_NOT_FOUND:
        return ProbeResult(
            is_ok=False, message=f"端点上没有 {path}，请检查部署地址"
        )
    if status >= HTTP_BAD_REQUEST:
        return ProbeResult(is_ok=False, message=f"端点回了 HTTP {status}")
    return (
        _health_result(response)
        if path == "/health"
        else _models_result(response)
    )


def _health_result(response: httpx.Response) -> ProbeResult:
    """读取 MinerU 就绪状态。Args: response。"""
    try:
        body: object = response.json()
    except ValueError:
        body = None
    healthy = isinstance(body, dict) and cast("dict[str, object]", body).get(
        "status"
    ) in ("healthy", "ok", "ready")
    return ProbeResult(
        is_ok=healthy,
        message="MinerU 已就绪" if healthy else "MinerU 未报告就绪",
    )


def _models_result(response: httpx.Response) -> ProbeResult:
    """读取兼容端点的模型清单。Args: response。"""
    names = _model_names(response)
    if names is None:
        return ProbeResult(
            is_ok=False, message="端点通了，但 /models 的应答不是 OpenAI 口径"
        )
    return ProbeResult(
        is_ok=True,
        message=f"端点可用，自报 {len(names)} 个模型",
        model_names=names,
    )


def _model_names(response: httpx.Response) -> list[str] | None:
    """从 `/models` 的应答里取模型代号；不成形给 `None`。

    Args: response。
    """
    try:
        body: object = response.json()
    except ValueError:
        return None
    if not isinstance(body, dict):
        return None
    rows = cast("dict[str, Any]", body).get("data")
    if not isinstance(rows, list):
        return None
    names: list[str] = []
    for row in cast("list[object]", rows):
        if not isinstance(row, dict):
            continue
        name = cast("dict[str, Any]", row).get("id")
        if isinstance(name, str) and name:
            names.append(name)
    return sorted(set(names))[:MAX_LISTED_MODELS]
