"""保存前用 GetEndpoints 读取端点的公开证书。"""

import asyncio
import socket
from base64 import b64encode
from hashlib import sha256
from ipaddress import ip_address

from asyncua import Client, ua
from asyncua.crypto.security_policies import SecurityPolicyBasic256Sha256

from collector_server.apps.collect.drivers.opcua.security import (
    validate_server_certificate,
)
from collector_server.apps.collect.errors import CollectError
from collectwire.http import validate_http_ip
from collectwire.opcua import (
    MAX_CERTIFICATE_DER_BYTES,
    CertificateDiscoveryIn,
    CertificateDiscoveryOut,
)

DISCOVERY_TIMEOUT_S = 3.5
DER_SEQUENCE_TAG = 0x30
DER_HEADER_BYTES = 2
LONG_LENGTH = 0x80
MAX_LENGTH_BYTES = 3


class CertificateDiscoveryFailed(CollectError):
    """端点公开证书不可用。"""

    reason: str = "certificate_discovery_failed"


class _DiscoveryClient(Client):
    async def connect_socket(self) -> None:
        """拨号使用已校验的 IP，OPC UA 请求仍使用原 Endpoint。"""
        port = self.server_url.port
        if port is None:
            raise CertificateDiscoveryFailed("端点缺少端口")
        records = await asyncio.get_running_loop().getaddrinfo(
            self.server_url.hostname, port, type=socket.SOCK_STREAM
        )
        addresses = [ip_address(record[4][0]) for record in records]
        if not addresses:
            raise CertificateDiscoveryFailed("端点未解析到可达地址")
        for address in addresses:
            validate_http_ip(address)
        await self.uaclient.connect_socket(str(addresses[0]), port)


def _leaf_certificate(chain: bytes) -> bytes:
    if len(chain) < DER_HEADER_BYTES or chain[0] != DER_SEQUENCE_TAG:
        raise CertificateDiscoveryFailed("端点证书不是 DER 格式")
    size = chain[1]
    header = DER_HEADER_BYTES
    if size >= LONG_LENGTH:
        length_bytes = size - LONG_LENGTH
        if not 1 <= length_bytes <= MAX_LENGTH_BYTES:
            raise CertificateDiscoveryFailed("端点证书长度无效")
        header += length_bytes
        size = int.from_bytes(chain[2:header], "big")
    if size <= 0 or header + size > min(len(chain), MAX_CERTIFICATE_DER_BYTES):
        raise CertificateDiscoveryFailed("端点证书长度无效")
    return chain[: header + size]


def _candidates(
    endpoints: list[ua.EndpointDescription],
) -> set[tuple[bytes, str]]:
    return {
        (
            _leaf_certificate(endpoint.ServerCertificate),
            endpoint.Server.ApplicationUri,
        )
        for endpoint in endpoints
        if endpoint.SecurityMode == ua.MessageSecurityMode.SignAndEncrypt
        and endpoint.SecurityPolicyUri == SecurityPolicyBasic256Sha256.URI
        and endpoint.ServerCertificate
        and endpoint.Server.ApplicationUri
        and any(
            token.TokenType == ua.UserTokenType.Anonymous
            for token in endpoint.UserIdentityTokens
        )
    }


async def discover_certificate(
    request: CertificateDiscoveryIn,
) -> CertificateDiscoveryOut:
    """查询支持签名加密和匿名认证的唯一证书。Args: request。"""
    client = _DiscoveryClient(request.endpoint, timeout=DISCOVERY_TIMEOUT_S)
    try:
        async with asyncio.timeout(DISCOVERY_TIMEOUT_S):
            endpoints = await client.connect_and_get_server_endpoints()
        candidates = _candidates(endpoints)
        if len(candidates) != 1:
            raise CertificateDiscoveryFailed("端点未返回唯一的匿名加密证书")
        ((certificate, uri),) = candidates
        validate_server_certificate(
            certificate, client.server_url.hostname or "", uri
        )
        return CertificateDiscoveryOut(
            sha256=sha256(certificate).hexdigest(),
            certificate_der=b64encode(certificate).decode("ascii"),
            application_uri=uri,
        )
    except (OSError, TimeoutError, ua.UaError, ValueError):
        raise CertificateDiscoveryFailed("无法获取有效的端点公开证书") from None
    finally:
        client.disconnect_socket()
