"""验证 WebSocket 连接取消清理、发送关闭竞态与握手拒绝码契约。"""

import asyncio
import uuid
from datetime import timedelta
from typing import Any, cast

import anyio
from fastapi import WebSocket, WebSocketDisconnect
from realtime_hub.apps.channel.api.ws import (
    AUTH_SUBPROTOCOL,
    CLOSE_DEPENDENCY_DOWN,
    CLOSE_UNAUTHENTICATED,
    PUBLIC_SUBPROTOCOL,
    _decode,
    _serve,
)
from realtime_hub.apps.channel.api.ws import (
    _handshake as run_ws_handshake,
)
from realtime_hub.apps.channel.errors import UserCodesUnavailable
from realtime_hub.apps.channel.services import (
    AuthenticationRejected,
    Connection,
    ConnectionRegistry,
    Handshake,
    PublicGrantRejected,
)
from realtime_hub.apps.channel.services.session import (
    CLOSE_ANONYMOUS_QUOTA,
    CLOSE_PUBLIC_GRANT_REVOKED,
)
from realtime_hub.container import Container

from lib.utils.timeutils import utcnow


class SlowSession:
    """异步执行关闭清理的假会话。"""

    def __init__(self) -> None:
        """初始化已关闭连接列表与注册表。"""
        self.closed: list[uuid.UUID] = []
        self.connections = ConnectionRegistry()

    async def open(
        self,
        handshake: Handshake,
        *,
        send: Any,
        send_frame: Any,
        close: Any = None,
    ) -> Connection:
        """登记新连接并返回连接对象。

        Args: handshake, send, send_frame, close。
        """
        connection = Connection(
            id=uuid.uuid4(),
            user_id=handshake.user_id,
            codes=handshake.codes,
            expires_at=handshake.expires_at,
            send=send,
            send_frame=send_frame,
            close=close,
        )
        self.connections.add(connection)
        return connection

    async def close(self, connection_id: uuid.UUID) -> None:
        """经异步让出后记录已关闭的连接标识。Args: connection_id。"""
        await asyncio.sleep(0)
        self.closed.append(connection_id)


class SilentSocket:
    """始终不返回入站帧的假连接。"""

    async def receive(self) -> dict[str, object]:
        """永久等待以模拟静默连接。"""
        await asyncio.Event().wait()
        raise AssertionError("到不了这里")  # pragma: no cover - 上一行不返回


def _handshake() -> Handshake:
    """构造有效的登录态握手结果。"""
    return Handshake(
        user_id=uuid.uuid4(),
        codes=frozenset({"opcua:view"}),
        expires_at=utcnow() + timedelta(minutes=15),
    )


async def test_a_cancelled_connection_still_gets_swept() -> None:
    """验证连接在取消域中被取消后仍能完成清理关闭。"""
    session = SlowSession()
    container = cast(
        "Container",
        type(
            "C",
            (),
            {"session": session, "connections": session.connections},
        )(),
    )

    with anyio.move_on_after(0.01):
        await _serve(cast("WebSocket", SilentSocket()), container, _handshake())

    assert len(session.closed) == 1


class VanishingSession:
    """打开连接时立即模拟对端断开的假会话。"""

    def __init__(self) -> None:
        """初始化已关闭连接记录列表。"""
        self.closed: list[uuid.UUID] = []

    async def open(
        self, _handshake: Handshake, **_transport: Any
    ) -> Connection:
        """抛出断开异常模拟握手后对端离开。Args: _handshake, _transport。"""
        raise WebSocketDisconnect(code=1006)

    async def close(self, connection_id: uuid.UUID) -> None:
        """记录被关闭的连接标识。Args: connection_id。"""
        self.closed.append(connection_id)


async def test_a_peer_that_left_during_open_ends_quietly() -> None:
    """验证建连阶段对端断开时服务安静结束且不重复关闭。"""
    session = VanishingSession()
    container = cast("Container", type("C", (), {"session": session})())

    await _serve(cast("WebSocket", SilentSocket()), container, _handshake())

    assert session.closed == []


def test_frame_with_no_text_has_no_decoded_command() -> None:
    """验证帧解码仅接受可解析为对象的文本消息。"""
    assert _decode(None) is None
    assert _decode('{"type":"ping"}') == {"type": "ping"}
    assert _decode("[]") is None


class ClosingRaceSocket:
    """模拟关闭后继续发送或重复关闭会抛出异常的假连接。"""

    def __init__(self) -> None:
        """初始化关闭记录与入站触发状态。"""
        self.closed_codes: list[int] = []
        self.is_closed = False
        self._release_frame = asyncio.Event()
        self._delivered = False

    def trigger_bad_frame(self) -> None:
        """放行一条格式错误的入站文本帧。"""
        self._release_frame.set()

    async def receive(self) -> dict[str, object]:
        """在触发后投递一次坏帧，随后保持等待。"""
        if not self._delivered:
            await self._release_frame.wait()
            self._delivered = True
            return {"type": "websocket.receive", "text": "not-json"}
        await asyncio.Event().wait()
        raise AssertionError("到不了这里")  # pragma: no cover - 上一行不返回

    async def send_json(self, _payload: dict[str, object]) -> None:
        """在连接已关闭时抛出运行时错误。Args: _payload。"""
        if self.is_closed:
            raise RuntimeError(
                'Cannot call "send" once a close message has been sent.'
            )

    async def send_text(self, _frame: str) -> None:
        """在连接已关闭时抛出运行时错误。Args: _frame。"""
        if self.is_closed:
            raise RuntimeError(
                'Cannot call "send" once a close message has been sent.'
            )

    async def close(self, code: int = 1000) -> None:
        """记录关闭码并在重复关闭时抛出运行时错误。Args: code。"""
        if self.is_closed:
            raise RuntimeError(
                'Cannot call "send" once a close message has been sent.'
            )
        self.is_closed = True
        self.closed_codes.append(code)


async def test_send_after_sweeper_close_ends_quietly() -> None:
    """验证并发关闭后在途发送与重复关闭不泄漏异常。"""
    session = SlowSession()
    socket = ClosingRaceSocket()
    container = cast(
        "Container",
        type(
            "C",
            (),
            {"session": session, "connections": session.connections},
        )(),
    )
    task = asyncio.create_task(
        _serve(cast("WebSocket", socket), container, _handshake())
    )
    await asyncio.sleep(0)
    (connection,) = session.connections.all_connections()
    assert connection.close is not None
    await connection.send_frame('{"type":"data"}')
    await connection.close(4003)
    await connection.close(4001)
    socket.trigger_bad_frame()
    await asyncio.wait_for(task, 1.0)
    assert socket.closed_codes == [4003]
    assert session.closed == [connection.id]


async def test_in_flight_send_racing_with_close_maps_runtime_error() -> None:
    """验证发送中途遭遇并发关闭时安静转为断开清理。"""
    entered = asyncio.Event()
    proceed = asyncio.Event()

    class RacingSocket(ClosingRaceSocket):
        """在发送阶段等待并发关闭触发的假连接。"""

        async def send_json(self, payload: dict[str, object]) -> None:
            """通知进入发送并在放行后委托父类处理。Args: payload。"""
            entered.set()
            await proceed.wait()
            await super().send_json(payload)

    session = SlowSession()
    socket = RacingSocket()
    container = cast(
        "Container",
        type(
            "C",
            (),
            {"session": session, "connections": session.connections},
        )(),
    )
    task = asyncio.create_task(
        _serve(cast("WebSocket", socket), container, _handshake())
    )
    await asyncio.sleep(0)
    (connection,) = session.connections.all_connections()
    assert connection.close is not None
    socket.trigger_bad_frame()
    await asyncio.wait_for(entered.wait(), 1.0)
    await connection.close(4003)
    proceed.set()
    await asyncio.wait_for(task, 1.0)
    assert socket.closed_codes == [4003]
    assert session.closed == [connection.id]


class _HandshakeProbeSocket:
    """记录握手接受与关闭事件顺序的假连接。"""

    def __init__(self, protocols: str | None) -> None:
        """初始化子协议请求头与事件列表。Args: protocols。"""
        self.headers = (
            {"sec-websocket-protocol": protocols}
            if protocols is not None
            else {}
        )
        self.events: list[tuple[str, object]] = []

    async def accept(self, *, subprotocol: str | None = None) -> None:
        """记录接受握手事件及选定子协议。Args: subprotocol。"""
        self.events.append(("accept", subprotocol))

    async def close(self, *, code: int = 1000) -> None:
        """记录关闭握手事件及状态码。Args: code。"""
        self.events.append(("close", code))


class _HandshakeStubSession:
    """按配置返回握手结果或抛出拒绝异常的假会话。"""

    def __init__(
        self,
        *,
        error: Exception | None = None,
        has_quota: bool = True,
    ) -> None:
        """初始化鉴权错误与配额状态。Args: error, has_quota。"""
        self._error = error
        self._has_quota = has_quota

    async def authenticate(self, _credential: str) -> Handshake:
        """按预设结果执行登录态握手认证。Args: _credential。"""
        if self._error is not None:
            raise self._error
        return _handshake()

    async def authenticate_public(self, _credential: str) -> Handshake:
        """按预设结果执行公开票据握手认证。Args: _credential。"""
        if self._error is not None:
            raise self._error
        return _handshake()

    def has_room(self, _handshake: Handshake) -> bool:
        """返回预设的配额余量状态。Args: _handshake。"""
        return self._has_quota


async def test_rejected_handshakes_accept_before_close_with_exact_code() -> (
    None
):
    """验证握手被拒时按子协议约定发出对应关闭码。"""
    cases: list[
        tuple[str | None, Exception | None, bool, list[tuple[str, object]]]
    ] = [
        (
            f"{AUTH_SUBPROTOCOL}, secret-bad-token",
            AuthenticationRejected("bad"),
            True,
            [("accept", AUTH_SUBPROTOCOL), ("close", CLOSE_UNAUTHENTICATED)],
        ),
        (
            f"{PUBLIC_SUBPROTOCOL}, unknown-ticket",
            PublicGrantRejected("revoked"),
            True,
            [
                ("accept", PUBLIC_SUBPROTOCOL),
                ("close", CLOSE_PUBLIC_GRANT_REVOKED),
            ],
        ),
        (
            f"{AUTH_SUBPROTOCOL}, good-token",
            UserCodesUnavailable("auth down"),
            True,
            [("accept", AUTH_SUBPROTOCOL), ("close", CLOSE_DEPENDENCY_DOWN)],
        ),
        (
            f"{PUBLIC_SUBPROTOCOL}, crowded-ticket",
            None,
            False,
            [("accept", PUBLIC_SUBPROTOCOL), ("close", CLOSE_ANONYMOUS_QUOTA)],
        ),
        (
            None,
            None,
            True,
            [("accept", None), ("close", CLOSE_UNAUTHENTICATED)],
        ),
        (
            "secret-raw-token-without-marker",
            None,
            True,
            [("close", CLOSE_UNAUTHENTICATED)],
        ),
    ]
    for raw_header, error, has_quota, expected in cases:
        socket = _HandshakeProbeSocket(raw_header)
        container = cast(
            "Container",
            type(
                "C",
                (),
                {
                    "session": _HandshakeStubSession(
                        error=error, has_quota=has_quota
                    )
                },
            )(),
        )
        result = await run_ws_handshake(cast("WebSocket", socket), container)
        assert result is None
        assert socket.events == expected
