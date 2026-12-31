"""验证认证审计日志按已验证的网关来源地址或连接地址记录客户端 IP。"""

import pytest
from starlette.requests import Request

from auth_server.apps.auth.deps import _client_ip

_EDGE_KEY = "isolated-proxy-test"  # 测试用网关审计校验密钥
_CONNECTION_IP = "192.0.2.17"  # 测试用直连客户端地址


@pytest.mark.parametrize(
    ("address", "expected"),
    [
        ("198.51.100.9", "198.51.100.9"),
        ("2001:0db8:0:0::4", "2001:db8::4"),
        ("unavailable", _CONNECTION_IP),
    ],
)
def test_audit_address_comes_from_the_verified_edge(
    address: str, expected: str
) -> None:
    """验证携带有效网关凭证时采用规范化后的来源地址或回退连接地址。

    Args: address, expected。
    """
    request = Request(
        {
            "type": "http",
            "client": (_CONNECTION_IP, 8100),
            "headers": [
                (b"x-edge-source-ip", address.encode()),
                (b"x-edge-audit-key", _EDGE_KEY.encode()),
            ],
        }
    )
    assert _client_ip(request, _EDGE_KEY) == expected


def test_direct_operation_keeps_its_connection_address() -> None:
    """验证直连请求保留其真实连接地址作为审计来源。"""
    request = Request(
        {"type": "http", "client": (_CONNECTION_IP, 8100), "headers": []}
    )
    assert _client_ip(request, _EDGE_KEY) == _CONNECTION_IP


def test_source_metadata_without_edge_proof_keeps_the_connection_address() -> (
    None
):
    """验证缺少网关凭证时忽略伪造来源头并保留连接地址。"""
    request = Request(
        {
            "type": "http",
            "client": (_CONNECTION_IP, 8100),
            "headers": [(b"x-edge-source-ip", b"198.51.100.9")],
        }
    )
    assert _client_ip(request, _EDGE_KEY) == _CONNECTION_IP
