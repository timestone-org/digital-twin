"""提供 FunASR WebSocket 地址校验与连接创建能力。"""

import logging
from typing import override
from urllib.parse import urlsplit

from pydantic import SecretStr
from websockets.asyncio.client import connect
from websockets.typing import Subprotocol

FUNASR_SUBPROTOCOL = Subprotocol("binary")  # FunASR 二进制子协议


def is_funasr_url(value: str) -> bool:
    """校验 FunASR WebSocket 地址格式是否合法。

    Args: value。
    """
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
    """禁止重定向的 WebSocket 连接器。"""

    @override
    def process_redirect(self, exc: Exception) -> Exception:
        """直接返回重定向异常以拒绝跳转。

        Args: exc。
        """
        return exc


class _HandshakeLogger(logging.LoggerAdapter[logging.Logger]):
    """抑制调试级别输出的握手日志适配器。"""

    @override
    def isEnabledFor(self, level: int) -> bool:
        """判断指定日志级别是否允许输出。

        Args: level。
        """
        return level >= logging.INFO and super().isEnabledFor(level)


def funasr_connection(
    url: str, api_key: SecretStr | None, *, timeout_s: float
) -> connect:
    """创建携带可选鉴权头的 FunASR WebSocket 连接。

    Args: url, api_key, timeout_s。
    """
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
