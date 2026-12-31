"""WS 凭据期限必须独立于客户端入站帧推进。"""

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import cast

import pytest
from fastapi import WebSocket
from realtime_hub.apps.channel.api.ws import _pump
from realtime_hub.apps.channel.services import Connection, ConnectionRegistry
from realtime_hub.apps.channel.services.session import CLOSE_TOKEN_EXPIRED
from realtime_hub.container import Container

from lib.testing import FrozenClock

NOW = datetime(2026, 9, 7, 8, 0, tzinfo=UTC)  # 基准测试时刻
OLD_EXPIRY = NOW + timedelta(seconds=120)  # 初始到期时刻
NEW_EXPIRY = NOW + timedelta(seconds=600)  # 续期后到期时刻


class AdvancingDeadlineWaiter:
    """在未变更凭据时直接推进冻结时钟的等待器。"""

    def __init__(self, clock: FrozenClock) -> None:
        """初始化等待器使用的冻结时钟。Args: clock。"""
        self._clock = clock

    async def __call__(self, changed: asyncio.Event, timeout_s: float) -> None:
        """等待一次调度并在凭据未变更时推进时钟。Args: changed, timeout_s。"""
        await asyncio.sleep(0)
        if not changed.is_set():
            self._clock.advance(timeout_s)


class RecordingSocket:
    """记录关闭时机并可选送入换票帧的假连接。"""

    def __init__(
        self, clock: FrozenClock, warning_sent: asyncio.Event, token: str | None
    ) -> None:
        """初始化假连接。Args: clock, warning_sent, token。"""
        self._clock = clock
        self._warning_sent = warning_sent
        self._token = token
        self._delivered = False
        self.closed: list[tuple[int, datetime]] = []

    async def receive(self) -> dict[str, object]:
        """按需在提醒后投递一次换票消息。"""
        if self._token is not None and not self._delivered:
            await self._warning_sent.wait()
            self._delivered = True
            return {
                "type": "websocket.receive",
                "text": json.dumps({"action": "reauth", "token": self._token}),
            }
        await asyncio.Event().wait()
        raise AssertionError("静默连接不会收到入站帧")

    async def close(self, code: int) -> None:
        """记录关闭状态码与关闭时刻。Args: code。"""
        self.closed.append((code, self._clock()))


class RefreshingSession:
    """处理换票消息并更新连接过期时间的假会话。"""

    def __init__(self, expires_at: datetime | None) -> None:
        """初始化换票后的目标过期时间。Args: expires_at。"""
        self._expires_at = expires_at
        self.reauth_count = 0

    async def dispatch(
        self, connection: Connection, message: dict[str, object]
    ) -> None:
        """在收到换票动作时推进连接有效期。Args: connection, message。"""
        if message.get("action") != "reauth" or self._expires_at is None:
            return
        self.reauth_count += 1
        connection.expires_at = self._expires_at
        connection.credential_changed.set()


async def _run_deadline(
    *, refreshed_expires_at: datetime | None
) -> tuple[list[dict[str, object]], RecordingSocket, RefreshingSession]:
    """运行期限测试并返回消息、连接与会话。Args: refreshed_expires_at。"""
    clock = FrozenClock(NOW)
    warning_sent = asyncio.Event()
    sent: list[dict[str, object]] = []

    async def send(message: dict[str, object]) -> None:
        """记录下行控制消息并标记换票提醒已发出。Args: message。"""
        sent.append(message)
        if message.get("event") == "reauth_required":
            warning_sent.set()

    async def send_frame(_frame: str) -> None:
        """丢弃待发送的文本帧。Args: _frame。"""
        return None  # noqa: RET501

    socket = RecordingSocket(
        clock,
        warning_sent,
        "renewed-access" if refreshed_expires_at is not None else None,
    )
    connection = Connection(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        codes=frozenset({"opcua:view"}),
        expires_at=OLD_EXPIRY,
        send=send,
        send_frame=send_frame,
        close=socket.close,
    )
    connections = ConnectionRegistry()
    connections.add(connection)
    session = RefreshingSession(refreshed_expires_at)
    container = cast(
        "Container",
        type(
            "FakeContainer",
            (),
            {"connections": connections, "session": session},
        )(),
    )

    await _pump(
        cast("WebSocket", socket),
        container,
        connection_id=connection.id,
        clock=clock,
        deadline_waiter=AdvancingDeadlineWaiter(clock),
    )
    return sent, socket, session


async def test_silent_connection_gets_warning_then_expiry_close() -> None:
    """验证静默连接会依次收到换票提醒和过期关闭。"""
    sent, socket, _session = await _run_deadline(refreshed_expires_at=None)

    assert sent == [{"type": "system", "event": "reauth_required"}]
    assert socket.closed == [(CLOSE_TOKEN_EXPIRED, OLD_EXPIRY)]


async def test_reauth_reschedules_close_past_the_old_expiry() -> None:
    """验证换票成功后过期关闭时间延后至新期限。"""
    sent, socket, session = await _run_deadline(refreshed_expires_at=NEW_EXPIRY)

    assert session.reauth_count == 1
    assert len(sent) == 2
    assert socket.closed == [(CLOSE_TOKEN_EXPIRED, NEW_EXPIRY)]


async def test_short_ttl_60s_waits_half_ttl_before_prompting_reauth() -> None:
    """验证短有效期连接按半数时长等待后才发送换票提醒。"""
    clock = FrozenClock(NOW)
    prompt_times: list[datetime] = []

    async def send(message: dict[str, object]) -> None:
        """记录换票提醒发送时刻。Args: message。"""
        if message.get("event") == "reauth_required":
            prompt_times.append(clock())

    async def send_frame(_frame: str) -> None:
        """丢弃待发送的文本帧。Args: _frame。"""
        return None  # noqa: RET501

    expiry = NOW + timedelta(seconds=60)
    socket = RecordingSocket(clock, asyncio.Event(), None)
    connection = Connection(
        id=uuid.uuid4(),
        user_id=None,
        codes=frozenset(),
        expires_at=expiry,
        reauth_lead_s=30.0,
        send=send,
        send_frame=send_frame,
        close=socket.close,
    )
    connections = ConnectionRegistry()
    connections.add(connection)
    container = cast(
        "Container",
        type(
            "FakeContainer",
            (),
            {"connections": connections, "session": RefreshingSession(None)},
        )(),
    )

    await _pump(
        cast("WebSocket", socket),
        container,
        connection_id=connection.id,
        clock=clock,
        deadline_waiter=AdvancingDeadlineWaiter(clock),
    )

    assert prompt_times == [NOW + timedelta(seconds=30)]
    assert socket.closed == [(CLOSE_TOKEN_EXPIRED, expiry)]


async def test_expired_connection_without_close_callback_raises() -> None:
    """验证缺少关闭回调的过期连接会显式报错而非绕锁关闭。"""
    clock = FrozenClock(OLD_EXPIRY)

    async def send(_message: dict[str, object]) -> None:
        """丢弃待发送的 JSON 消息。Args: _message。"""
        return None  # noqa: RET501

    async def send_frame(_frame: str) -> None:
        """丢弃待发送的文本帧。Args: _frame。"""
        return None  # noqa: RET501

    connection = Connection(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        codes=frozenset(),
        expires_at=OLD_EXPIRY,
        send=send,
        send_frame=send_frame,
    )
    connections = ConnectionRegistry()
    connections.add(connection)
    container = cast(
        "Container",
        type(
            "FakeContainer",
            (),
            {"connections": connections, "session": RefreshingSession(None)},
        )(),
    )
    socket = RecordingSocket(clock, asyncio.Event(), None)

    with pytest.raises(RuntimeError, match="连接缺少关闭回调"):
        await _pump(
            cast("WebSocket", socket),
            container,
            connection_id=connection.id,
            clock=clock,
            deadline_waiter=AdvancingDeadlineWaiter(clock),
        )
    assert socket.closed == []
