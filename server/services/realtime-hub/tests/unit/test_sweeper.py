"""验证匿名连接授权复核的保留、撤回、过期关闭与异常处理契约。"""

import asyncio
import uuid
from datetime import timedelta
from typing import cast

import pytest
from fastapi import WebSocket
from realtime_hub.apps.channel.api.ws import (
    _pump,
)  # pyright: ignore[reportPrivateUsage]  # 收发循环无公开入口
from realtime_hub.apps.channel.services import (
    Connection,
    ConnectionRegistry,
    GrantedTopic,
    PublicConnectionSweeper,
    public_alias,
    ticket_fingerprint,
)
from realtime_hub.apps.channel.services import sweeper as sweeper_module
from realtime_hub.apps.channel.services.session import (
    CLOSE_PUBLIC_GRANT_REVOKED,
    CLOSE_TOKEN_EXPIRED,
)
from realtime_hub.container import Container

from lib.utils.timeutils import utcnow

TICKET = "public-ticket-1"  # 测试公开访问票据
TOPIC = "dashboard:2b0f0e0e-0000-4000-8000-000000000001"  # 测试大屏主题


class FakeGrants:
    """按固定映射返回存活授权票据的假授权表。"""

    def __init__(self, granted: dict[str, str]) -> None:
        """初始化存活授权映射。Args: granted。"""
        self.granted = granted

    async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
        """筛选给定票据指纹中仍存活的授权。Args: ticket_hashes。"""
        return {
            item: topic
            for item, topic in self.granted.items()
            if item in ticket_hashes
        }


def _anonymous(
    *, ttl_s: int = 3600, ticket: str = TICKET
) -> tuple[Connection, list[int]]:
    """构造匿名连接并返回其关闭状态码记录列表。Args: ttl_s, ticket。"""
    closed: list[int] = []

    async def send(_message: dict[str, object]) -> None:
        """丢弃待发送的 JSON 消息。Args: _message。"""
        return None  # noqa: RET501

    async def send_frame(_frame: str) -> None:
        """丢弃待发送的文本帧。Args: _frame。"""
        return None  # noqa: RET501

    async def close(code: int) -> None:
        """记录连接关闭状态码。Args: code。"""
        closed.append(code)

    now = utcnow()
    connection = Connection(
        id=uuid.uuid4(),
        user_id=None,
        codes=frozenset(),
        expires_at=now + timedelta(seconds=ttl_s),
        send=send,
        send_frame=send_frame,
        grant=GrantedTopic(
            ticket_hash=ticket_fingerprint(ticket),
            alias=public_alias(ticket),
            topic=TOPIC,
        ),
        close=close,
    )
    return connection, closed


def _logged_in() -> Connection:
    """构造用于验证不受复核影响的已登录连接。"""

    async def send(_message: dict[str, object]) -> None:
        """丢弃待发送的 JSON 消息。Args: _message。"""
        return None  # noqa: RET501

    async def send_frame(_frame: str) -> None:
        """丢弃待发送的文本帧。Args: _frame。"""
        return None  # noqa: RET501

    async def close(_code: int) -> None:
        """断言登录态连接不会被授权复核关闭。Args: _code。"""
        raise AssertionError("登录态连接不该被授权复核关掉")

    now = utcnow()
    return Connection(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        codes=frozenset({"dashboard:view"}),
        expires_at=now - timedelta(seconds=1),
        send=send,
        send_frame=send_frame,
        close=close,
    )


def _sweeper(
    connections: ConnectionRegistry, granted: dict[str, str]
) -> PublicConnectionSweeper:
    """构造使用假授权表的匿名连接复核器。Args: connections, granted。"""
    return PublicConnectionSweeper(
        connections=connections,
        grants=FakeGrants(granted),  # type: ignore[arg-type]  # 结构相同的假件
        interval_s=60.0,
    )


async def test_a_live_grant_keeps_the_connection() -> None:
    """验证授权仍有效时保留匿名连接。"""
    connections = ConnectionRegistry()
    connection, closed = _anonymous()
    connections.add(connection)
    sweeper = _sweeper(connections, {ticket_fingerprint(TICKET): TOPIC})

    assert await sweeper.sweep_once() == 0
    assert closed == []


async def test_a_revoked_grant_closes_the_connection() -> None:
    """验证授权撤回时以约定关闭码断开匿名连接。"""
    connections = ConnectionRegistry()
    connection, closed = _anonymous()
    connections.add(connection)
    sweeper = _sweeper(connections, {})

    assert await sweeper.sweep_once() == 1
    assert closed == [CLOSE_PUBLIC_GRANT_REVOKED]


async def test_a_grant_pointing_elsewhere_closes_the_connection() -> None:
    """验证授权改指其他主题时断开旧匿名连接。"""
    connections = ConnectionRegistry()
    connection, closed = _anonymous()
    connections.add(connection)
    sweeper = _sweeper(connections, {ticket_fingerprint(TICKET): "别的主题"})

    assert await sweeper.sweep_once() == 1
    assert closed == [CLOSE_PUBLIC_GRANT_REVOKED]


async def test_an_expired_connection_is_closed_with_the_reauth_code() -> None:
    """验证过期的匿名连接以换票重连码关闭。"""
    connections = ConnectionRegistry()
    connection, closed = _anonymous(ttl_s=-1)
    connections.add(connection)
    sweeper = _sweeper(connections, {ticket_fingerprint(TICKET): TOPIC})

    assert await sweeper.sweep_once() == 1
    assert closed == [CLOSE_TOKEN_EXPIRED]


async def test_logged_in_connections_are_left_alone() -> None:
    """验证复核过程忽略已登录连接。"""
    connections = ConnectionRegistry()
    connections.add(_logged_in())
    sweeper = _sweeper(connections, {})

    assert await sweeper.sweep_once() == 0


async def test_no_anonymous_connection_means_no_query() -> None:
    """验证无匿名连接时不发起授权查询。"""

    class Exploding:
        """若被调用即断言失败的假授权表。"""

        async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
            """拒绝意外的授权查询。Args: ticket_hashes。"""
            raise AssertionError(f"没有匿名连接时不该打库：{ticket_hashes}")

    connections = ConnectionRegistry()
    connections.add(_logged_in())
    sweeper = PublicConnectionSweeper(
        connections=connections,
        grants=Exploding(),  # type: ignore[arg-type]  # 结构相同的假件
        interval_s=60.0,
    )

    assert await sweeper.sweep_once() == 0


async def test_the_loop_sweeps_until_it_is_stopped() -> None:
    """验证复核循环启动幂等并持续执行至停止。"""
    connections = ConnectionRegistry()
    connection, closed = _anonymous()
    connections.add(connection)
    sweeper = PublicConnectionSweeper(
        connections=connections,
        grants=FakeGrants({}),  # type: ignore[arg-type]  # 结构相同的假件
        interval_s=0.01,
    )

    await sweeper.start()
    await sweeper.start()
    await asyncio.sleep(0.05)
    await sweeper.stop()

    assert closed[0] == CLOSE_PUBLIC_GRANT_REVOKED


async def test_stopping_a_sweeper_that_never_started_is_safe() -> None:
    """验证停止未启动的复核器不会报错。"""
    connections = ConnectionRegistry()
    sweeper = _sweeper(connections, {})

    await sweeper.stop()

    assert await sweeper.sweep_once() == 0


async def test_one_bad_round_does_not_stop_the_loop() -> None:
    """验证单轮查询失败不会终止后续周期复核。"""

    class Flaky:
        """首轮抛出异常、后续正常返回的假授权表。"""

        def __init__(self) -> None:
            """初始化轮次计数器。"""
            self.rounds = 0

        async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
            """首轮失败其余轮次返回全部存活。Args: ticket_hashes。"""
            self.rounds += 1
            if self.rounds == 1:
                raise RuntimeError("库抖了一下")
            return dict.fromkeys(ticket_hashes, TOPIC)

    connections = ConnectionRegistry()
    connection, closed = _anonymous()
    connections.add(connection)
    grants = Flaky()
    sweeper = PublicConnectionSweeper(
        connections=connections,
        grants=grants,  # type: ignore[arg-type]  # 结构相同的假件
        interval_s=0.01,
    )

    await sweeper.start()
    await asyncio.sleep(0.06)
    await sweeper.stop()

    assert grants.rounds > 1
    assert closed == []


async def test_a_connection_that_cannot_be_closed_is_skipped() -> None:
    """验证关闭抛错的连接会被跳过而不中断本轮复核。"""

    async def send(_message: dict[str, object]) -> None:
        """丢弃待发送的 JSON 消息。Args: _message。"""
        return None  # noqa: RET501

    async def send_frame(_frame: str) -> None:
        """丢弃待发送的文本帧。Args: _frame。"""
        return None  # noqa: RET501

    async def close(_code: int) -> None:
        """模拟连接已断开导致的关闭错误。Args: _code。"""
        raise ConnectionResetError("socket 已死")

    now = utcnow()
    connections = ConnectionRegistry()
    connections.add(
        Connection(
            id=uuid.uuid4(),
            user_id=None,
            codes=frozenset(),
            expires_at=now + timedelta(seconds=60),
            send=send,
            send_frame=send_frame,
            grant=GrantedTopic(
                ticket_hash=ticket_fingerprint(TICKET),
                alias=public_alias(TICKET),
                topic=TOPIC,
            ),
            close=close,
        )
    )
    sweeper = _sweeper(connections, {})

    assert await sweeper.sweep_once() == 0


async def test_a_connection_without_a_close_port_is_skipped() -> None:
    """验证缺少关闭回调的连接会被安全跳过。"""

    async def send(_message: dict[str, object]) -> None:
        """丢弃待发送的 JSON 消息。Args: _message。"""
        return None  # noqa: RET501

    async def send_frame(_frame: str) -> None:
        """丢弃待发送的文本帧。Args: _frame。"""
        return None  # noqa: RET501

    now = utcnow()
    connections = ConnectionRegistry()
    connections.add(
        Connection(
            id=uuid.uuid4(),
            user_id=None,
            codes=frozenset(),
            expires_at=now + timedelta(seconds=60),
            send=send,
            send_frame=send_frame,
            grant=GrantedTopic(
                ticket_hash=ticket_fingerprint(TICKET),
                alias=public_alias(TICKET),
                topic=TOPIC,
            ),
        )
    )
    sweeper = _sweeper(connections, {})

    assert await sweeper.sweep_once() == 0


async def test_a_stuck_close_neither_stalls_the_sweep_nor_keeps_the_feed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关闭卡住不阻塞其他连接且仍摘除原连接。Args: monkeypatch。"""
    monkeypatch.setattr(sweeper_module, "CLOSE_TIMEOUT_S", 0.05)
    connections = ConnectionRegistry()
    stuck, _stuck_closed = _anonymous()
    other, other_closed = _anonymous()

    async def never_closes(_code: int) -> None:
        """模拟永久挂起的关闭操作。Args: _code。"""
        await asyncio.Event().wait()

    stuck.close = never_closes
    for item in (stuck, other):
        connections.add(item)
    sweeper = _sweeper(connections, {})

    async with asyncio.timeout(1):
        closed = await sweeper.sweep_once()

    assert (closed, other_closed, connections.get(stuck.id)) == (
        1,
        [CLOSE_PUBLIC_GRANT_REVOKED],
        None,
    )


class _SilentSocket:
    """接收与关闭均保持挂起的假连接。"""

    async def receive(self) -> dict[str, object]:
        """保持等待模拟对端无入站消息。"""
        await asyncio.Event().wait()
        raise AssertionError("静默连接不会收到入站帧")

    async def close(self, _code: int) -> None:
        """保持等待模拟关闭挂起。Args: _code。"""
        await asyncio.Event().wait()


async def test_a_stuck_close_still_ends_that_connections_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关闭卡住时被摘除连接的收发循环仍能结束。Args: monkeypatch。"""
    monkeypatch.setattr(sweeper_module, "CLOSE_TIMEOUT_S", 0.05)
    connections = ConnectionRegistry()
    stuck, _closed = _anonymous()
    socket = _SilentSocket()
    stuck.close = socket.close
    connections.add(stuck)
    container = cast(
        "Container",
        type(
            "FakeContainer", (), {"connections": connections, "session": None}
        )(),
    )
    loop = asyncio.create_task(
        _pump(cast("WebSocket", socket), container, connection_id=stuck.id)
    )
    await asyncio.sleep(0)

    await _sweeper(connections, {}).sweep_once()

    async with asyncio.timeout(1):
        await loop
    assert (loop.done(), connections.get(stuck.id)) == (True, None)


async def test_sweeper_removes_connection_before_calling_close() -> None:
    """验证复核器在调用关闭前已将连接从注册表移除。"""
    connections = ConnectionRegistry()
    connection, closed = _anonymous()
    seen_in_registry_during_close: list[bool] = []

    async def recording_close(code: int) -> None:
        """记录关闭回调执行时连接是否仍在注册表。Args: code。"""
        seen_in_registry_during_close.append(
            connections.get(connection.id) is not None
        )
        closed.append(code)

    connection.close = recording_close
    connections.add(connection)

    assert await _sweeper(connections, {}).sweep_once() == 1
    assert closed == [CLOSE_PUBLIC_GRANT_REVOKED]
    assert seen_in_registry_during_close == [False]
    assert connection.credential_changed.is_set()


async def test_all_expired_connections_skip_grant_query() -> None:
    """验证全部匿名连接已过期时直接以过期码关闭且不查授权库。"""

    class Exploding:
        """若被调用即断言失败的假授权表。"""

        async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
            """拒绝意外的授权查询。Args: ticket_hashes。"""
            raise AssertionError(f"全部连接已过期时不该打库：{ticket_hashes}")

    connections = ConnectionRegistry()
    connection, closed = _anonymous(ttl_s=-1)
    connections.add(connection)
    sweeper = PublicConnectionSweeper(
        connections=connections,
        grants=Exploding(),  # type: ignore[arg-type]  # 结构相同的假件
        interval_s=60.0,
    )

    assert await sweeper.sweep_once() == 1
    assert closed == [CLOSE_TOKEN_EXPIRED]


async def test_mixed_expired_and_live_connections_query_only_unexpired() -> (
    None
):
    """验证混合场景仅向授权库查询未过期匿名连接的票据指纹。"""

    class RecordingGrants:
        """记录实际查询的指纹集合的假授权表。"""

        def __init__(self, granted: dict[str, str]) -> None:
            """初始化有效授权映射与查询记录。Args: granted。"""
            self.granted = granted
            self.queried: list[frozenset[str]] = []

        async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
            """记录查询指纹并返回匹配的存活授权。Args: ticket_hashes。"""
            self.queried.append(ticket_hashes)
            return {
                item: topic
                for item, topic in self.granted.items()
                if item in ticket_hashes
            }

    connections = ConnectionRegistry()
    expired_conn, expired_closed = _anonymous(ttl_s=-1, ticket="expired-ticket")
    live_conn, live_closed = _anonymous(ttl_s=3600, ticket="live-ticket")
    connections.add(expired_conn)
    connections.add(live_conn)
    live_hash = ticket_fingerprint("live-ticket")
    grants = RecordingGrants({live_hash: TOPIC})
    sweeper = PublicConnectionSweeper(
        connections=connections,
        grants=grants,  # type: ignore[arg-type]  # 结构相同的假件
        interval_s=60.0,
    )

    assert await sweeper.sweep_once() == 1
    assert grants.queried == [frozenset({live_hash})]
    assert expired_closed == [CLOSE_TOKEN_EXPIRED]
    assert live_closed == []
