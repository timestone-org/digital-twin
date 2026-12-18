"""连接被取消掉时，摘除还跑不跑得完。

⚠ 这一条单独存在，是因为契约层看不见它：真实握手那批用例里，摘除跑没跑完
都不影响断言，漏掉时唯一的痕迹是库里留下一行永远不会有人来收的订阅——而
扇出仍然会按主题找到它。
"""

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
    """摘除要过一次 await 才做完的会话，替下真的 SessionService。

    ⚠ 那次 await 是关键：取消在挂起点送达，而摘除但凡碰一次库（真实现要清
    订阅行）就会挂起一次——没有 shield 的话它就断在那里。
    """

    def __init__(self) -> None:
        self.closed: list[uuid.UUID] = []
        self.connections = ConnectionRegistry()

    async def open(
        self, handshake: Handshake, *, send: Any, send_frame: Any
    ) -> Connection:
        connection = Connection(
            id=uuid.uuid4(),
            user_id=handshake.user_id,
            codes=handshake.codes,
            expires_at=handshake.expires_at,
            send=send,
            send_frame=send_frame,
        )
        await self.connections.add(connection)
        return connection

    async def close(self, connection_id: uuid.UUID) -> None:
        await asyncio.sleep(0)
        self.closed.append(connection_id)


class SilentSocket:
    """永远收不到下一帧的连接——用例要的是「停在收帧那一步再被取消」。

    ⚠ 只有 `receive`：这条路径上发帧与关连接都没人调，补出来的空方法
    只会让人以为它们参与了断言。
    """

    async def receive(self) -> dict[str, object]:
        await asyncio.Event().wait()
        raise AssertionError("到不了这里")  # pragma: no cover - 上一行不返回


def _handshake() -> Handshake:
    return Handshake(
        user_id=uuid.uuid4(),
        codes=frozenset({"opcua:view"}),
        expires_at=utcnow() + timedelta(minutes=15),
    )


async def test_a_cancelled_connection_still_gets_swept() -> None:
    """⚠ 取消必须用 anyio 的取消域，不能只 `task.cancel()`。

    `task.cancel()` 只送一次，`finally` 里之后的 await 照常跑得完，用例于是
    怎么写都绿；而真实的取消来自取消域（服务器的任务组、关停），它在**每个**
    挂起点重新送达——摘除的第一个 await 就断在那里。
    """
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
    """发 connected 帧时对端已经走了的会话。"""

    def __init__(self) -> None:
        self.closed: list[uuid.UUID] = []

    async def open(
        self, _handshake: Handshake, **_transport: Any
    ) -> Connection:
        raise WebSocketDisconnect(code=1006)

    async def close(self, connection_id: uuid.UUID) -> None:
        self.closed.append(connection_id)


async def test_a_peer_that_left_during_open_ends_quietly() -> None:
    session = VanishingSession()
    container = cast("Container", type("C", (), {"session": session})())

    await _serve(cast("WebSocket", SilentSocket()), container, _handshake())

    assert session.closed == []


def test_frame_with_no_text_has_no_decoded_command() -> None:
    assert _decode(None) is None
    assert _decode('{"type":"ping"}') == {"type": "ping"}
    assert _decode("[]") is None


class ClosingRaceSocket:
    """模拟 Starlette WebSocket：close 后再 send_json 立即抛 RuntimeError。"""

    def __init__(self) -> None:
        self.closed_codes: list[int] = []
        self.is_closed = False
        self._release_frame = asyncio.Event()
        self._delivered = False

    def trigger_bad_frame(self) -> None:
        self._release_frame.set()

    async def receive(self) -> dict[str, object]:
        if not self._delivered:
            await self._release_frame.wait()
            self._delivered = True
            return {"type": "websocket.receive", "text": "not-json"}
        await asyncio.Event().wait()
        raise AssertionError("到不了这里")  # pragma: no cover - 上一行不返回

    async def send_json(self, _payload: dict[str, object]) -> None:
        if self.is_closed:
            raise RuntimeError(
                'Cannot call "send" once a close message has been sent.'
            )

    async def send_text(self, _frame: str) -> None:
        if self.is_closed:
            raise RuntimeError(
                'Cannot call "send" once a close message has been sent.'
            )

    async def close(self, code: int = 1000) -> None:
        if self.is_closed:
            raise RuntimeError(
                'Cannot call "send" once a close message has been sent.'
            )
        self.is_closed = True
        self.closed_codes.append(code)


async def test_send_after_sweeper_close_ends_quietly() -> None:
    """复核并发关闭后，在途帧触发的发送与二次关闭不得泄漏 RuntimeError。"""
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
    (connection,) = await session.connections.all_connections()
    assert connection.close is not None
    # 打开状态下正常发帧，再模拟复核关闭与二次幂等关闭
    await connection.send_frame('{"type":"data"}')
    await connection.close(4003)
    await connection.close(4001)
    socket.trigger_bad_frame()
    await asyncio.wait_for(task, 1.0)
    assert socket.closed_codes == [4003]
    assert session.closed == [connection.id]


async def test_in_flight_send_racing_with_close_maps_runtime_error() -> None:
    """发帧已进入 websocket.send_json 后被并发 close 打断时应转为断开。"""
    entered = asyncio.Event()
    proceed = asyncio.Event()

    class RacingSocket(ClosingRaceSocket):
        async def send_json(self, payload: dict[str, object]) -> None:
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
    (connection,) = await session.connections.all_connections()
    assert connection.close is not None
    socket.trigger_bad_frame()
    await asyncio.wait_for(entered.wait(), 1.0)
    await connection.close(4003)
    proceed.set()
    await asyncio.wait_for(task, 1.0)
    assert socket.closed_codes == [4003]
    assert session.closed == [connection.id]


class _HandshakeProbeSocket:
    """记录 accept 与 close 顺序，验证握手拒绝能发出精确关闭帧。"""

    def __init__(self, protocols: str | None) -> None:
        self.headers = (
            {"sec-websocket-protocol": protocols}
            if protocols is not None
            else {}
        )
        self.events: list[tuple[str, object]] = []

    async def accept(self, *, subprotocol: str | None = None) -> None:
        self.events.append(("accept", subprotocol))

    async def close(self, *, code: int = 1000) -> None:
        self.events.append(("close", code))


class _HandshakeStubSession:
    """按配置抛出鉴权异常或返回满额状态。"""

    def __init__(
        self,
        *,
        error: Exception | None = None,
        has_quota: bool = True,
    ) -> None:
        self._error = error
        self._has_quota = has_quota

    async def authenticate(self, _credential: str) -> Handshake:
        if self._error is not None:
            raise self._error
        return _handshake()

    async def authenticate_public(self, _credential: str) -> Handshake:
        if self._error is not None:
            raise self._error
        return _handshake()

    async def has_room(self, _handshake: Handshake) -> bool:
        return self._has_quota


async def test_rejected_handshakes_accept_before_close_with_exact_code() -> (
    None
):
    """BUG-030: 识别到标记或无子协议时先 accept 再 close，送达关闭码。"""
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
