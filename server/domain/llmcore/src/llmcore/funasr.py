"""FunASR 的 WebSocket 地址校验与握手。"""

import logging
from typing import override
from urllib.parse import urlsplit

from pydantic import SecretStr
from websockets.asyncio.client import connect
from websockets.typing import Subprotocol

FUNASR_SUBPROTOCOL = Subprotocol("binary")


def is_funasr_url(value: str) -> bool:
    """检查目录地址，凭据由单独字段提供。Args: value。"""
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        return False
    return (
        url.scheme in ("ws", "wss")
        and bool(url.hostname)
        and port != 0
        and url.username is None
        and not any(char in value for char in ("?", "#", "\\"))
        and all(char.isprintable() and not char.isspace() for char in value)
    )


class _DirectConnect(connect):
    """仅连接配置的地址。"""

    @override
    def process_redirect(self, exc: Exception) -> Exception:
        """保留握手失败，避免凭据随跳转发送。Args: exc。"""
        return exc


class _HandshakeLogger(logging.LoggerAdapter[logging.Logger]):
    """屏蔽带请求头与语音帧的传输层调试日志。"""

    @override
    def isEnabledFor(self, level: int) -> bool:
        """过滤 DEBUG 日志。Args: level。"""
        return level >= logging.INFO and super().isEnabledFor(level)


def funasr_connection(
    url: str, api_key: SecretStr | None, *, timeout_s: float
) -> connect:
    """创建一次 FunASR 握手。Args: url, api_key, timeout_s。"""
    secret = api_key.get_secret_value() if api_key is not None else ""
    return _DirectConnect(
        url,
        additional_headers=(
            {"Authorization": f"Bearer {secret}"} if secret else None
        ),
        subprotocols=[FUNASR_SUBPROTOCOL],
        open_timeout=timeout_s,
        close_timeout=timeout_s,
        logger=_HandshakeLogger(logging.getLogger(__name__)),
    )
