"""封装带失效传输检测、空闲探活与统一异常转换的异步 Redis 客户端构造。"""

from typing import Any, Protocol

from redis.asyncio import Redis
from redis.asyncio.connection import (
    Connection,
    ConnectionPool,
    SSLConnection,
    parse_url,
)
from redis.exceptions import RedisError

from lib.errors.base import DependencyUnavailable

_HEALTH_CHECK_INTERVAL_S = 30.0  # 复用空闲连接前的探活间隔秒数
_CLOSED_TRANSPORT_MARKERS = (  # 底层异步事件循环传输关闭异常关键词
    "handler is closed",
    "transport is closed",
    "closed=true",
)


class _WarnLogger(Protocol):
    """定义记录探活告警所需的最小日志协议。"""

    def warning(self, event: str, msg: str, **fields: Any) -> None:
        """输出结构化告警日志。Args: event, msg, fields。"""
        ...


def is_transport_error(error: BaseException) -> bool:
    """判断异常是否属于 Redis 驱动或底层传输关闭引发的基础设施故障。

    Args: error。
    """
    if isinstance(error, (RedisError, OSError)):
        return True
    if not isinstance(error, RuntimeError):
        return False
    lowered = str(error).lower()
    return any(marker in lowered for marker in _CLOSED_TRANSPORT_MARKERS)


def redis_unavailable(message: str) -> DependencyUnavailable:
    """将底层传输故障包装为统一的 Redis 依赖不可用异常。

    Args: message。
    """
    return DependencyUnavailable(message, context={"dependency": "redis"})


async def run_redis(awaitable: Any, *, message: str) -> Any:
    """执行异步 Redis 命令并将传输故障收敛为依赖不可用异常。

    Args: awaitable, message。
    """
    try:
        return await awaitable
    except Exception as error:
        if is_transport_error(error):
            raise redis_unavailable(message) from error
        raise


async def ping_redis(client: Redis, logger: _WarnLogger) -> bool:
    """检测异步 Redis 客户端连通性，遇传输故障记告警并返回假。

    Args: client, logger。
    """
    try:
        await client.ping()  # pyright: ignore[reportUnknownMemberType]  # 未标注
    except Exception as error:
        if is_transport_error(error):
            logger.warning("redis_ping_failed", "Redis 不可达", error=error)
            return False
        raise
    return True


def _is_writer_closing(writer: Any) -> bool:
    """判断底层写入流或传输句柄是否处于已关闭或正在关闭状态。

    Args: writer。
    """
    if writer.is_closing():
        return True
    transport = getattr(writer, "transport", None)
    return transport is not None and bool(transport.is_closing())


def _is_reader_eof(reader: Any) -> bool:
    """判断底层读取流是否已收到对端关闭信号。

    Args: reader。
    """
    at_eof = getattr(reader, "at_eof", None)
    return callable(at_eof) and bool(at_eof())


def _close_writer_quietly(writer: Any) -> None:
    """静默关闭残余写入句柄并忽略已关闭传输引发的底层异常。

    Args: writer。
    """
    close = getattr(writer, "close", None)
    if not callable(close):
        return
    try:
        close()
    except Exception as error:
        if not is_transport_error(error):
            raise


class _LiveConnectionBase(Connection):
    """在连接活性判定与空闲探活中自动隔离失效底层传输的连接基类。"""

    @property
    def is_connected(self) -> bool:
        """返回连接句柄存在、未收到对端关闭信号且底层传输未关闭的状态。"""
        reader = self._reader
        writer = self._writer
        return (
            reader is not None
            and writer is not None
            and not _is_reader_eof(reader)
            and not _is_writer_closing(writer)
        )

    def _clear_stale_handles(self) -> None:
        """复位解析器并关闭处于半关闭或已关闭状态的残余流句柄。"""
        writer = self._writer
        self._parser.on_disconnect()
        self.reset_should_reconnect()
        self._reader = None
        self._writer = None
        if writer is not None:
            _close_writer_quietly(writer)

    async def connect_check_health(self, *args: Any, **kwargs: Any) -> None:
        """在旧传输已关闭或对端已断连时先清理残余连接状态再重新建连。

        Args: args, kwargs。
        """
        if not self.is_connected and (
            self._reader is not None or self._writer is not None
        ):
            self._clear_stale_handles()
        await super().connect_check_health(*args, **kwargs)

    async def disconnect(self, *args: Any, **kwargs: Any) -> None:
        """断开连接并在传输已半关闭或失效时确保释放残余流句柄。

        Args: args, kwargs。
        """
        if not self.is_connected and (
            self._reader is not None or self._writer is not None
        ):
            self._clear_stale_handles()
        await super().disconnect(*args, **kwargs)

    async def check_health(self) -> None:
        """空闲探活检测到半开或已关闭套接字时先断开并重连一次。"""
        try:
            await super().check_health()
        except Exception as error:
            if not is_transport_error(error):
                raise
            await self.disconnect(nowait=True)
            await self.connect_check_health(check_health=False)


class LiveConnection(_LiveConnectionBase):
    """带传输活性校验与空闲探活自愈的明文 TCP 异步连接。"""


class LiveSSLConnection(_LiveConnectionBase, SSLConnection):
    """带传输活性校验与空闲探活自愈的 TLS 异步连接。"""


_LIVE_CONNECTION_CLASSES: dict[type[Any] | None, type[Any]] = {  # 连接类映射
    None: LiveConnection,
    Connection: LiveConnection,
    SSLConnection: LiveSSLConnection,
}


def open_redis(url: str, *, timeout_s: float) -> Redis:
    """按连接串构造带传输活性检测与空闲探活的异步 Redis 客户端。

    Args: url, timeout_s。
    """
    options: dict[str, Any] = {
        "decode_responses": True,
        "socket_timeout": timeout_s,
        "socket_connect_timeout": timeout_s,
        "health_check_interval": _HEALTH_CHECK_INTERVAL_S,
        **parse_url(url),
    }
    base = options.get("connection_class")
    if base in _LIVE_CONNECTION_CLASSES:
        options["connection_class"] = _LIVE_CONNECTION_CLASSES[base]
    client = Redis(connection_pool=ConnectionPool(**options))
    client.auto_close_connection_pool = True
    return client
