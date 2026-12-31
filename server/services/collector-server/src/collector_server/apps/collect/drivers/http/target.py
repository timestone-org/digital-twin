"""提供 HTTP 出站目标授权校验与地址解析固定能力（ADR-0057）。"""

import asyncio
import ipaddress
import socket
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

from collector_server.apps.collect.drivers.base import DriverConnection
from collector_server.apps.collect.drivers.http.errors import (
    HttpConfigurationInvalid,
    HttpRequestFailed,
)
from collectwire.http import HttpOptions, http_origin, validate_http_ip


@dataclass(frozen=True)
class HttpTarget:
    """表示已完成校验与解析的请求目标。"""

    url: httpx.URL
    host: str
    hostname: str


def authorize_targets(
    connection: DriverConnection, options: HttpOptions
) -> None:
    """校验网络开关与目标端点是否在允许清单内。

    Args: connection, options。
    """
    if not connection.is_network_access_enabled:
        raise HttpConfigurationInvalid("HTTP 采集未在采集进程启用")
    try:
        allowed = {http_origin(value) for value in connection.allowed_endpoints}
        origins = [http_origin(connection.endpoint)]
        token_origin = options.token_origin()
        if token_origin is not None:
            origins.append(token_origin)
        if any(origin not in allowed for origin in origins):
            raise HttpConfigurationInvalid("HTTP 目标未列入采集进程允许清单")
    except ValueError as error:
        raise HttpConfigurationInvalid("HTTP 目标或允许清单不合法") from error


async def resolve_target(endpoint: str) -> HttpTarget:
    """解析并校验目标地址后生成固定请求目标。

    Args: endpoint。
    """
    parsed = urlsplit(endpoint)
    hostname = parsed.hostname or ""
    try:
        address = ipaddress.ip_address(hostname)
    except ValueError:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        try:
            records = await asyncio.get_running_loop().getaddrinfo(
                hostname, port, type=socket.SOCK_STREAM
            )
        except OSError as error:
            raise HttpRequestFailed("HTTP 目标 DNS 解析失败") from error
        addresses = [ipaddress.ip_address(record[4][0]) for record in records]
        if not addresses:
            raise HttpRequestFailed("HTTP 目标 DNS 未返回地址") from None
        for address in addresses:
            _validate_address(address)
        address = addresses[0]
    else:
        _validate_address(address)
    url = httpx.URL(endpoint)
    return HttpTarget(
        url=url.copy_with(host=str(address)),
        host=url.netloc.decode("ascii"),
        hostname=url.raw_host.decode("ascii"),
    )


def _validate_address(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> None:
    """校验解析得到的 IP 地址是否允许访问。

    Args: address。
    """
    try:
        validate_http_ip(address)
    except ValueError as error:
        raise HttpConfigurationInvalid(str(error)) from error
