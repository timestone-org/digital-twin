"""FunASR WebSocket 地址校验与握手安全契约：拒跳转带凭据、屏蔽调试帧日志。"""

import logging

import pytest
from pydantic import SecretStr
from websockets.uri import parse_uri

from llmcore.funasr import (
    FUNASR_SUBPROTOCOL,
    _DirectConnect,
    _HandshakeLogger,
    funasr_connection,
    is_funasr_url,
)


@pytest.mark.parametrize(
    ("url", "is_valid"),
    [
        ("ws://funasr.internal:10095", True),
        ("wss://asr.example.com/ws/2pass", True),
        ("http://funasr.internal:10095", False),
        ("https://asr.example.com/ws", False),
        ("ws://", False),
        ("ws://funasr.internal:0", False),
        ("ws://funasr.internal:99999", False),
        ("ws://user:pass@funasr.internal:10095", False),
        ("ws://funasr.internal:10095?token=1", False),
        ("ws://funasr.internal:10095#frag", False),
        ("ws://funasr.internal\\path", False),
        ("ws://funasr.internal/path with space", False),
        ("ws://funasr.internal/\x07bell", False),
    ],
    ids=[
        "valid-ws",
        "valid-wss-path",
        "reject-http",
        "reject-https",
        "reject-empty-host",
        "reject-port-zero",
        "reject-invalid-port",
        "reject-userinfo",
        "reject-query",
        "reject-fragment",
        "reject-backslash",
        "reject-space",
        "reject-control-char",
    ],
)
def test_is_funasr_url_enforces_scheme_host_and_credential_boundaries(
    url: str, is_valid: bool
) -> None:
    """验证语音服务地址校验严格限定协议、主机与无凭据边界。

    Args: url, is_valid。
    """
    assert is_funasr_url(url) is is_valid


def test_direct_connect_returns_redirect_exception_without_following() -> None:
    """验证直连对象拒绝跟随重定向并保留超时与日志封装。"""
    connection = funasr_connection(
        "ws://funasr.internal:10095",
        SecretStr("top-secret-token"),
        timeout_s=5.0,
    )
    assert isinstance(connection, _DirectConnect)
    sentinel = RuntimeError("redirect blocked")
    assert connection.process_redirect(sentinel) is sentinel
    assert connection.open_timeout == 5.0
    assert isinstance(connection.logger, _HandshakeLogger)


async def test_funasr_connection_wires_bearer_and_binary_subprotocol() -> None:
    """验证连接工厂正确配置认证请求头、超时与子协议。"""
    with_key = funasr_connection(
        "wss://asr.example.com/ws",
        SecretStr("asr-key-123"),
        timeout_s=3.5,
    )
    without_key = funasr_connection(
        "ws://funasr.internal:10095",
        None,
        timeout_s=2.0,
    )
    assert with_key.additional_headers == {
        "Authorization": "Bearer asr-key-123"
    }
    conn = with_key.protocol_factory(parse_uri("wss://asr.example.com/ws"))
    assert conn.close_timeout == 3.5
    assert conn.protocol.available_subprotocols == [FUNASR_SUBPROTOCOL]
    assert without_key.additional_headers is None
    plain = without_key.protocol_factory(
        parse_uri("ws://funasr.internal:10095")
    )
    assert plain.close_timeout == 2.0
    assert plain.protocol.available_subprotocols == [FUNASR_SUBPROTOCOL]


def test_handshake_logger_suppresses_debug_but_allows_info_and_above() -> None:
    """验证握手日志封装抑制调试级别并保留信息及以上级别。"""
    base = logging.getLogger("llmcore.funasr.test")
    base.setLevel(logging.DEBUG)
    adapter = _HandshakeLogger(base)
    assert adapter.isEnabledFor(logging.DEBUG) is False
    assert adapter.isEnabledFor(logging.INFO) is True
    assert adapter.isEnabledFor(logging.WARNING) is True
