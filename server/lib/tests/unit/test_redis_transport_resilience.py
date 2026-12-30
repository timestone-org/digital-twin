"""验证 Redis 客户端对已关闭传输句柄与空闲断链的检测、自愈及异常转换。"""

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from redis.asyncio.connection import (
    AbstractConnection,
    UnixDomainSocketConnection,
)

from lib.cache._redis import (
    LiveConnection,
    LiveSSLConnection,
    open_redis,
)
from lib.cache.client import Cache
from lib.cache.pubsub import PubSub
from lib.errors.base import DependencyUnavailable
from lib.stream import RedisStream, StreamGroup

_CLOSED_HANDLER_ERROR = (  # 模拟 uvloop 底层已关闭传输句柄抛出的运行时异常
    "unable to perform operation on "
    "<TCPTransport closed=True reading=False>; the handler is closed"
)


class _FailingClient:
    """按指定异常失败的异步 Redis 客户端替身。"""

    def __init__(self, error: Exception) -> None:
        """初始化待抛出的异常实例。Args: error。"""
        self._error = error

    async def get(self, _key: str) -> str | None:
        """模拟读取命令失败。Args: _key。"""
        raise self._error

    async def ping(self) -> bool:
        """模拟探活命令失败。"""
        raise self._error

    async def publish(self, _channel: str, _message: str) -> int:
        """模拟发布命令失败。Args: _channel, _message。"""
        raise self._error

    async def xadd(self, _stream: str, _fields: dict[str, str]) -> str:
        """模拟写入消息流失败。Args: _stream, _fields。"""
        raise self._error

    async def xgroup_create(
        self, _stream: str, _group: str, **_kwargs: Any
    ) -> None:
        """模拟建组命令失败。Args: _stream, _group, _kwargs。"""
        raise self._error

    async def xinfo_groups(self, _stream: str) -> list[dict[str, Any]]:
        """模拟查询消费组信息失败。Args: _stream。"""
        raise self._error


async def test_cache_converts_closed_transport_runtime_error() -> None:
    """验证缓存操作遇底层传输句柄已关闭异常时转为依赖不可用。"""
    cache = Cache(url="redis://unused:6379/0")
    cache._client = _FailingClient(  # type: ignore[assignment]  # 测试注入
        RuntimeError(_CLOSED_HANDLER_ERROR)
    )
    with pytest.raises(DependencyUnavailable) as exc_info:
        await cache.get("k")
    assert exc_info.value.context == {"dependency": "redis"}


async def test_cache_converts_os_error_and_keeps_unrelated_runtime_error() -> (
    None
):
    """验证缓存转换传输层系统错误但不吞掉无关运行时编程错误。"""
    cache = Cache(url="redis://unused:6379/0")
    cache._client = _FailingClient(  # type: ignore[assignment]  # 测试注入
        ConnectionResetError("peer reset")
    )
    with pytest.raises(DependencyUnavailable):
        await cache.get("k")

    cache._client = _FailingClient(  # type: ignore[assignment]  # 测试注入
        RuntimeError("unrelated programming error")
    )
    with pytest.raises(RuntimeError, match="unrelated programming error"):
        await cache.get("k")


async def test_cache_ping_returns_false_on_closed_transport() -> None:
    """验证缓存探活遇底层传输关闭时返回假而非向外抛错。"""
    cache = Cache(url="redis://unused:6379/0")
    cache._client = _FailingClient(  # type: ignore[assignment]  # 测试注入
        RuntimeError(_CLOSED_HANDLER_ERROR)
    )
    assert await cache.ping() is False


async def test_pubsub_and_stream_convert_closed_transport_errors() -> None:
    """验证发布订阅与消息流客户端均将传输关闭异常收敛为依赖不可用。"""
    error = RuntimeError(_CLOSED_HANDLER_ERROR)
    pubsub = PubSub(url="redis://unused:6379/0")
    pubsub._client = _FailingClient(error)  # type: ignore[assignment]  # 测试注入
    with pytest.raises(DependencyUnavailable):
        await pubsub.publish("ch", {"a": 1})

    stream = RedisStream(url="redis://unused:6379/0")
    stream._client = _FailingClient(error)  # type: ignore[assignment]  # 测试注入
    group = StreamGroup(stream="s", group="g", consumer="c")
    assert await stream.ping() is False
    with pytest.raises(DependencyUnavailable):
        await stream.publish("s", {"a": "1"})
    with pytest.raises(DependencyUnavailable):
        await stream.ensure_group(group)
    with pytest.raises(DependencyUnavailable):
        await stream.is_group_idle(group)


async def test_pubsub_listen_converts_closed_transport_error() -> None:
    """验证订阅监听遇底层传输关闭时转为依赖不可用并释放订阅句柄。"""

    class _BrokenPubSub:
        """在订阅调用时抛出关闭传输异常的替身句柄。"""

        def __init__(self) -> None:
            """初始化关闭记录标记。"""
            self.aclose = AsyncMock()

        async def subscribe(self, *_channels: str) -> None:
            """模拟订阅命令失败。Args: _channels。"""
            raise RuntimeError(_CLOSED_HANDLER_ERROR)

    pubsub = PubSub(url="redis://unused:6379/0")
    broken = _BrokenPubSub()
    pubsub._open = lambda: broken  # type: ignore[method-assign,return-value]  # 测试注入
    with pytest.raises(DependencyUnavailable):
        async for _ in pubsub.listen(["ch"]):
            pass
    broken.aclose.assert_awaited_once()


async def test_live_connection_treats_closing_writer_as_disconnected() -> None:
    """验证底层写入流或传输已关闭时连接对象判定为未连接以便自动重连。"""
    cache = Cache(url="redis://unused:6379/0")
    pool = cache._client.connection_pool
    connection = pool.make_connection()

    class _FakeTransport:
        """模拟底层传输关闭状态的替身对象。"""

        def __init__(self, *, is_closing: bool) -> None:
            """初始化关闭状态。Args: is_closing。"""
            self._closing = is_closing

        def is_closing(self) -> bool:
            """返回传输是否已关闭。"""
            return self._closing

    class _FakeWriter:
        """模拟流写入器关闭状态的替身对象。"""

        def __init__(
            self, *, is_writer_closing: bool, is_transport_closing: bool
        ) -> None:
            """初始化写入器与底层传输关闭状态。

            Args: is_writer_closing, is_transport_closing。
            """
            self._closing = is_writer_closing
            self.transport = _FakeTransport(is_closing=is_transport_closing)

        def is_closing(self) -> bool:
            """返回写入器是否已关闭。"""
            return self._closing

    connection._reader = object()  # type: ignore[assignment]  # 测试注入
    connection._writer = _FakeWriter(  # type: ignore[assignment]  # 测试注入
        is_writer_closing=False, is_transport_closing=False
    )
    assert connection.is_connected is True

    connection._writer = _FakeWriter(  # type: ignore[assignment]  # 测试注入
        is_writer_closing=True, is_transport_closing=False
    )
    assert connection.is_connected is False

    connection._writer = _FakeWriter(  # type: ignore[assignment]  # 测试注入
        is_writer_closing=False, is_transport_closing=True
    )
    assert connection.is_connected is False
    connection._reader = None
    connection._writer = None
    await cache.close()


async def test_live_connection_resets_stale_handles_before_reconnect(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证残余已关闭句柄在重连前被清理并复位解析器状态。

    Args: monkeypatch。
    """
    connection = LiveConnection(host="unused", port=6379)
    parser = MagicMock()
    connection._parser = parser
    connection._reader = object()  # type: ignore[assignment]  # 测试注入

    class _ClosedWriter:
        """始终返回已关闭状态的写入器替身。"""

        def is_closing(self) -> bool:
            """返回已关闭状态。"""
            return True

    connection._writer = _ClosedWriter()  # type: ignore[assignment]  # 测试注入
    super_connect = AsyncMock()
    monkeypatch.setattr(
        AbstractConnection, "connect_check_health", super_connect
    )

    await connection.connect_check_health(
        check_health=False, retry_socket_connect=False
    )

    parser.on_disconnect.assert_called_once()
    assert connection._reader is None
    assert connection._writer is None
    super_connect.assert_awaited_once_with(
        check_health=False, retry_socket_connect=False
    )

    await connection.connect_check_health(check_health=True)
    assert parser.on_disconnect.call_count == 1
    assert super_connect.await_count == 2


async def test_live_connection_treats_reader_eof_as_disconnected_and_closes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证对端发来关闭信号形成半关闭连接时判定断连并释放残余写入句柄。

    Args: monkeypatch。
    """

    class _FakeReader:
        """模拟异步读取流对端关闭信号的替身对象。"""

        def __init__(self, *, is_eof: bool) -> None:
            """初始化对端关闭状态。Args: is_eof。"""
            self._is_eof = is_eof

        def at_eof(self) -> bool:
            """返回读取流是否已到达末尾。"""
            return self._is_eof

    class _TrackableWriter:
        """记录关闭调用并支持按需抛错的写入器替身。"""

        def __init__(self, *, close_error: Exception | None = None) -> None:
            """初始化写入器关闭行为。Args: close_error。"""
            self._close_error = close_error
            self.close_calls = 0

        def is_closing(self) -> bool:
            """返回写入器未处于本地关闭状态。"""
            return False

        def close(self) -> None:
            """记录关闭次数并在配置错误时抛出。"""
            self.close_calls += 1
            if self._close_error is not None:
                raise self._close_error

    connection = LiveConnection(host="unused", port=6379)
    parser = MagicMock()
    connection._parser = parser

    open_writer = _TrackableWriter()
    connection._reader = _FakeReader(  # type: ignore[assignment]  # 测试注入
        is_eof=False
    )
    connection._writer = open_writer  # type: ignore[assignment]  # 测试注入
    assert connection.is_connected is True

    super_disconnect = AsyncMock()
    monkeypatch.setattr(AbstractConnection, "disconnect", super_disconnect)
    await connection.disconnect(nowait=True)
    assert open_writer.close_calls == 0
    super_disconnect.assert_awaited_once_with(nowait=True)

    eof_writer = _TrackableWriter()
    connection._reader = _FakeReader(  # type: ignore[assignment]  # 测试注入
        is_eof=True
    )
    connection._writer = eof_writer  # type: ignore[assignment]  # 测试注入
    assert connection.is_connected is False

    super_connect = AsyncMock()
    monkeypatch.setattr(
        AbstractConnection, "connect_check_health", super_connect
    )
    await connection.connect_check_health(check_health=False)
    assert eof_writer.close_calls == 1
    assert connection._reader is None
    assert connection._writer is None
    super_connect.assert_awaited_once_with(check_health=False)

    transport_err_writer = _TrackableWriter(
        close_error=RuntimeError(_CLOSED_HANDLER_ERROR)
    )
    connection._reader = _FakeReader(  # type: ignore[assignment]  # 测试注入
        is_eof=True
    )
    connection._writer = (  # type: ignore[assignment]  # 测试注入
        transport_err_writer
    )
    await connection.disconnect(nowait=True)
    assert transport_err_writer.close_calls == 1
    assert connection._reader is None
    assert connection._writer is None

    connection._reader = _FakeReader(  # type: ignore[assignment]  # 测试注入
        is_eof=True
    )
    connection._writer = None
    await connection.disconnect(nowait=True)
    assert connection._reader is None

    unexpected_err_writer = _TrackableWriter(
        close_error=ValueError("unexpected close failure")
    )
    connection._reader = _FakeReader(  # type: ignore[assignment]  # 测试注入
        is_eof=True
    )
    connection._writer = (  # type: ignore[assignment]  # 测试注入
        unexpected_err_writer
    )
    with pytest.raises(ValueError, match="unexpected close failure"):
        await connection.disconnect(nowait=True)

    connection._reader = None
    connection._writer = None
    await connection.disconnect(nowait=True)


async def test_live_connection_check_health_reconnects_on_transport_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证空闲探活失败时自动断开并重连一次，且不吞掉非传输异常。

    Args: monkeypatch。
    """
    connection = LiveConnection(
        host="unused", port=6379, health_check_interval=30.0
    )
    disconnect = AsyncMock()
    reconnect = AsyncMock()
    monkeypatch.setattr(connection, "disconnect", disconnect)
    monkeypatch.setattr(connection, "connect_check_health", reconnect)
    monkeypatch.setattr(
        AbstractConnection,
        "check_health",
        AsyncMock(side_effect=RuntimeError(_CLOSED_HANDLER_ERROR)),
    )

    await connection.check_health()

    disconnect.assert_awaited_once_with(nowait=True)
    reconnect.assert_awaited_once_with(check_health=False)

    monkeypatch.setattr(
        AbstractConnection,
        "check_health",
        AsyncMock(side_effect=ValueError("bad state")),
    )
    with pytest.raises(ValueError, match="bad state"):
        await connection.check_health()


async def test_open_redis_selects_live_connection_class_by_scheme() -> None:
    """验证 open_redis 按连接协议选择对应连接类并开启连接池自动关闭。"""
    plain = open_redis("redis://127.0.0.1:6379/0", timeout_s=1.5)
    tls = open_redis("rediss://127.0.0.1:6379/0", timeout_s=1.5)
    unix = open_redis("unix:///tmp/redis.sock?db=0", timeout_s=1.5)
    try:
        assert plain.connection_pool.connection_class is LiveConnection
        assert plain.auto_close_connection_pool is True
        assert tls.connection_pool.connection_class is LiveSSLConnection
        assert (
            unix.connection_pool.connection_class is UnixDomainSocketConnection
        )
    finally:
        await plain.aclose()
        await tls.aclose()
        await unix.aclose()


async def test_non_transport_errors_propagate_in_ping_pubsub_and_stream() -> (
    None
):
    """验证非传输类异常在探活、订阅与消息流操作中照常向上抛出。"""
    error = ValueError("unexpected")
    cache = Cache(url="redis://unused:6379/0")
    cache._client = _FailingClient(error)  # type: ignore[assignment]  # 测试注入
    with pytest.raises(ValueError, match="unexpected"):
        await cache.ping()

    stream = RedisStream(url="redis://unused:6379/0")
    stream._client = _FailingClient(error)  # type: ignore[assignment]  # 测试注入
    group = StreamGroup(stream="s", group="g", consumer="c")
    with pytest.raises(ValueError, match="unexpected"):
        await stream.ensure_group(group)
    with pytest.raises(ValueError, match="unexpected"):
        await stream.is_group_idle(group)

    class _BrokenPubSub:
        """在订阅调用时抛出非传输异常的替身句柄。"""

        def __init__(self) -> None:
            """初始化关闭记录标记。"""
            self.aclose = AsyncMock()

        async def subscribe(self, *_channels: str) -> None:
            """模拟订阅抛出业务无关值错误。Args: _channels。"""
            raise ValueError("unexpected")

    pubsub = PubSub(url="redis://unused:6379/0")
    broken = _BrokenPubSub()
    pubsub._open = lambda: broken  # type: ignore[method-assign,return-value]  # 测试注入
    with pytest.raises(ValueError, match="unexpected"):
        async for _ in pubsub.listen(["ch"]):
            pass
    broken.aclose.assert_awaited_once()
