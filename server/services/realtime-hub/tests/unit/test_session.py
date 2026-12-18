"""WS 会话语义的单元用例。

⚠ 这一层能存在，正是因为 `SessionService` 不认识 WebSocket：动作字典进、
信封字典出，传输由调用方注入。真实连接那条路径另有契约用例守。
"""

import asyncio
import json
import uuid
from datetime import timedelta

import anyio
import pytest
from realtime_hub.apps.channel.errors import (
    SubscriptionDenied,
    UserCodesUnavailable,
)
from realtime_hub.apps.channel.services import (
    AnonymousQuota,
    AuthenticationRejected,
    Connection,
    ConnectionRegistry,
    Handshake,
    PublicAccess,
    SessionDeps,
    SessionService,
    is_expired,
    needs_reauth,
    ticket_fingerprint,
)
from realtime_hub.apps.channel.services.session import (
    REAUTH_LEAD_S,
    TYPE_ACK,
    TYPE_ERROR,
    TYPE_SYSTEM,
)
from realtime_hub.apps.channel.services.user_codes import AccountUnusable
from sqlalchemy.exc import OperationalError
from starlette.websockets import WebSocketDisconnect

from lib.auth import JwtCodec
from lib.errors import DependencyUnavailable
from lib.utils.timeutils import utcnow

SECRET = "unit-test-secret-0123456789abcdef"
USER = "3fa85f64-5717-4562-b3fc-2c963f66afa6"


class FakeJournal:
    """只记在内存里的订阅账——单元层不碰库。"""

    def __init__(self) -> None:
        self.recorded: list[tuple[str, str]] = []
        self.users: list[str] = []

    async def record(self, *, connection_id, user_id, topic) -> None:
        self.recorded.append((str(connection_id), topic))
        self.users.append(str(user_id))

    async def forget(self, *, connection_id, topic) -> None:
        self.recorded = [
            item
            for item in self.recorded
            if item != (str(connection_id), topic)
        ]

    async def forget_all(self, connection_id) -> None:
        self.recorded = [
            item for item in self.recorded if item[0] != str(connection_id)
        ]


class FakeRegistry:
    """只认一个主题、只认一个码的假主题表。"""

    def __init__(self, *, topic: str = "opcua:1", code: str = "opcua:view"):
        self.topic = topic
        self.code = code
        self.denied_calls = 0

    async def authorize(self, *, topic: str, codes: frozenset[str]) -> str:
        if topic != self.topic:
            raise SubscriptionDenied("未登记")
        if self.code not in codes:
            raise SubscriptionDenied("码不够")
        return self.code

    async def denied_topics(
        self, *, topics: frozenset[str], codes: frozenset[str]
    ) -> frozenset[str]:
        self.denied_calls += 1
        if self.code in codes:
            return frozenset(topic for topic in topics if topic != self.topic)
        return topics


class FakeGrants:
    """按票据回主题的假授权表。`resolve` 认不出就是「没有授权」。"""

    def __init__(self, granted: dict[str, str] | None = None) -> None:
        self.granted = granted or {}

    async def resolve(self, ticket: str) -> str | None:
        return self.granted.get(ticket)

    async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
        return {
            ticket_fingerprint(ticket): topic
            for ticket, topic in self.granted.items()
            if ticket_fingerprint(ticket) in ticket_hashes
        }


def _codec() -> JwtCodec:
    return JwtCodec(
        signing_key=SECRET, verification_keys=(SECRET,), issuer="auth-server"
    )


# 「auth-server 说某个用户持有哪些码」。⚠ 由 `_token` 在签票时写入：真实链路
# 里码不在令牌载荷里，假件跟着从票里读的话，这条授权路径就只有测试自己验证自己
_GRANTED: dict[str, frozenset[str]] = {}


class FakeUserCodes:
    """按用户回权限码的假件。`error` 一设就模拟 auth-server 不可达。"""

    def __init__(self) -> None:
        self.error: Exception | None = None

    async def codes_of(self, user_id: object) -> frozenset[str]:
        if self.error is not None:
            raise self.error
        return _GRANTED.get(str(user_id), frozenset())


def _service(
    registry: FakeRegistry | None = None,
    codes: FakeUserCodes | None = None,
    grants: FakeGrants | None = None,
    quota: AnonymousQuota | None = None,
) -> tuple[SessionService, ConnectionRegistry]:
    connections = ConnectionRegistry()
    service = SessionService(
        SessionDeps(
            codec=_codec(),
            codes=codes or FakeUserCodes(),  # type: ignore[arg-type]  # 结构相同的假件
            registry=registry or FakeRegistry(),  # type: ignore[arg-type]  # 同上
            connections=connections,
            journal=FakeJournal(),  # type: ignore[arg-type]  # 同上
            public=PublicAccess(
                grants=grants or FakeGrants(),  # type: ignore[arg-type]  # 同上
                quota=quota or AnonymousQuota(max_total=100, max_per_ticket=10),
                ttl_s=3600,
            ),
        )
    )
    return service, connections


def _token(
    codes: tuple[str, ...] = ("opcua:view",),
    ttl_s: int = 900,
    subject: str = USER,
) -> str:
    raw, _claims = _codec().issue(
        subject=subject, token_type="access", ttl_s=ttl_s
    )
    _GRANTED[subject] = frozenset(codes)
    return raw


async def _open(
    service: SessionService,
) -> tuple[Connection, list[dict[str, object]]]:
    sent: list[dict[str, object]] = []

    async def send(message: dict[str, object]) -> None:
        sent.append(message)

    async def send_frame(frame: str) -> None:
        sent.append(json.loads(frame))

    handshake = await service.authenticate(_token())
    connection = await service.open(handshake, send=send, send_frame=send_frame)
    return connection, sent


async def test_handshake_yields_the_subject_and_its_codes() -> None:
    service, _connections = _service()
    handshake = await service.authenticate(_token(codes=("opcua:view", "a:b")))
    assert str(handshake.user_id) == USER
    assert handshake.codes == frozenset({"opcua:view", "a:b"})


async def test_open_announces_when_the_client_must_reauth() -> None:
    # ⚠ 明确告知，客户端不必自己解 token 猜
    service, _connections = _service()
    _connection, sent = await _open(service)
    assert sent[0]["type"] == TYPE_SYSTEM
    assert sent[0]["event"] == "connected"
    assert "reauth_before" in sent[0]


async def test_subscribe_binds_the_connection_and_acks() -> None:
    service, connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1", "req_id": "c1"}
    )
    assert sent[-1] == {"type": TYPE_ACK, "req_id": "c1", "action": "subscribe"}
    assert await connections.subscribers("opcua:1") == (connection,)


async def test_a_denied_subscribe_only_returns_an_error_frame() -> None:
    # ⚠ 不关连接：一次订阅失败不该断掉用户正在看的其它主题
    service, connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:404"}
    )
    assert sent[-1]["type"] == TYPE_ERROR
    assert await connections.subscribers("opcua:404") == ()


class BrokenRegistry(FakeRegistry):
    """判权那一步撞上库抖动的假主题表。"""

    async def authorize(self, **_kwargs: object) -> str:
        raise OperationalError("SELECT 1", {}, ConnectionError("pg gone"))


async def test_a_db_blip_on_subscribe_is_an_error_frame_not_a_disconnect() -> (
    None
):
    # ⚠ 一次订阅撞上库抖动不该把这条连接上的其它主题一起断掉（CONTEXT §6）
    service, connections = _service(registry=BrokenRegistry())
    connection, sent = await _open(service)

    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1", "req_id": "c"}
    )

    assert (
        sent[-1]["type"],
        sent[-1]["code"],
        sent[-1]["req_id"],
        await connections.subscribers("opcua:1"),
    ) == (TYPE_ERROR, DependencyUnavailable.code, "c", ())


async def test_a_failed_journal_write_leaves_no_live_subscription() -> None:
    # ⚠ 回了 error 帧却照样收数据，客户端与服务端对「订没订上」各说各话
    service, connections = _service()
    connection, sent = await _open(service)

    async def broken_record(**_kwargs: object) -> None:
        raise OperationalError("INSERT", {}, ConnectionError("pg gone"))

    service._journal.record = broken_record  # type: ignore[method-assign]  # 测试注入

    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )

    assert (sent[-1]["type"], await connections.subscribers("opcua:1")) == (
        TYPE_ERROR,
        (),
    )


async def test_an_unknown_action_is_a_client_error_not_a_disconnect() -> None:
    service, _connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(connection, {"action": "explode"})
    assert sent[-1]["type"] == TYPE_ERROR


async def test_subscribe_without_a_topic_is_rejected() -> None:
    service, _connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(connection, {"action": "subscribe"})
    assert sent[-1]["type"] == TYPE_ERROR


async def test_unsubscribe_is_idempotent() -> None:
    service, connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "unsubscribe", "topic": "opcua:1"}
    )
    assert sent[-1]["type"] == TYPE_ACK
    assert await connections.subscribers("opcua:1") == ()


async def test_reauth_replaces_the_codes_and_the_deadline() -> None:
    service, _connections = _service()
    connection, sent = await _open(service)
    before = connection.expires_at
    await service.dispatch(
        connection,
        {"action": "reauth", "token": _token(codes=("opcua:manage",))},
    )
    assert sent[-1]["type"] == TYPE_ACK
    assert connection.codes == frozenset({"opcua:manage"})
    assert connection.expires_at >= before
    assert connection.credential_changed.is_set()


async def test_reauth_drops_subscriptions_that_no_longer_qualify() -> None:
    # ⚠ 降权的用户不该靠着一条老连接继续收数据
    service, connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )
    await service.dispatch(
        connection, {"action": "reauth", "token": _token(codes=("other:x",))}
    )
    assert await connections.subscribers("opcua:1") == ()
    revoked = [item for item in sent if item.get("event") == "unsubscribed"]
    assert len(revoked) == 1
    assert revoked[0]["reason"] == "permission_revoked"


async def test_a_peer_leaving_mid_action_stays_a_clean_disconnect() -> None:
    # ⚠ 对端在动作中途断开时，再回一帧 error 会撞上 starlette 的「已关闭」
    # RuntimeError，收发循环认不出它，干净的断开就成了一条未处理异常
    service, _connections = _service()
    connection, _sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )
    is_gone: list[bool] = []

    async def send(_message: dict[str, object]) -> None:
        if is_gone:
            raise RuntimeError(
                'Cannot call "send" once a close message has been sent.'
            )
        is_gone.append(True)
        raise WebSocketDisconnect(code=1006)

    connection.send = send

    with pytest.raises(WebSocketDisconnect):
        await service.dispatch(
            connection,
            {"action": "reauth", "token": _token(codes=("other:x",))},
        )


async def test_reauth_rechecks_all_topics_in_one_registry_call() -> None:
    registry = FakeRegistry()
    service, _connections = _service(registry=registry)
    connection, _sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )

    await service.dispatch(connection, {"action": "reauth", "token": _token()})

    assert registry.denied_calls == 1


async def test_reauth_with_another_users_token_is_rejected() -> None:
    # ⚠ 换主体等于把订阅关系挂在了别人身上
    service, _connections = _service()
    connection, sent = await _open(service)
    other, _claims = _codec().issue(
        subject=str(uuid.uuid4()), token_type="access", ttl_s=900
    )
    await service.dispatch(connection, {"action": "reauth", "token": other})
    assert sent[-1]["type"] == TYPE_ERROR


async def test_reauth_without_a_token_is_rejected() -> None:
    service, _connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(connection, {"action": "reauth"})
    assert sent[-1]["type"] == TYPE_ERROR


async def test_permissions_come_from_auth_not_from_the_token() -> None:
    # ⚠ 码只认 auth-server 的回查，令牌载荷里塞什么都不作数：签发方压根不往
    # 载荷里放权限，读它等于每条连接都拿着空码集合——而空码的表现是每一次订阅
    # 都被拒 42005、HTTP 面却完全正常
    service, _connections = _service()
    raw, _claims = _codec().issue(
        subject=USER,
        token_type="access",
        ttl_s=900,
        extra={"permissions": ["forged:code"]},
    )
    _GRANTED[USER] = frozenset({"opcua:view"})

    handshake = await service.authenticate(raw)

    assert handshake.codes == frozenset({"opcua:view"})


async def test_embed_access_uses_auth_codes_and_300_second_expiry() -> None:
    service, _connections = _service()
    issued_at = utcnow().replace(microsecond=0)
    raw, _claims = _codec().issue(
        subject=USER,
        token_type="access",
        ttl_s=300,
        extra={"session_kind": "embed"},
        now=issued_at,
    )
    _GRANTED[USER] = frozenset({"opcua:view", "dashboard:view"})

    handshake = await service.authenticate(raw)

    assert (
        handshake.user_id,
        handshake.codes,
        handshake.expires_at,
        handshake.grant,
    ) == (
        uuid.UUID(USER),
        frozenset({"opcua:view", "dashboard:view"}),
        issued_at + timedelta(seconds=300),
        None,
    )


async def test_a_user_auth_grants_nothing_to_gets_an_empty_set() -> None:
    # ⚠ 空集意味着什么都订不了——安全的方向
    service, _connections = _service()
    stranger = "3fa85f64-5717-4562-b3fc-2c963f66af00"
    _GRANTED.pop(stranger, None)
    raw, _claims = _codec().issue(
        subject=stranger, token_type="access", ttl_s=900
    )
    assert (await service.authenticate(raw)).codes == frozenset()


async def test_auth_being_unreachable_fails_the_handshake_closed() -> None:
    # ⚠ 绝不能退化成空码放行：空码在授权那一步长得跟「你没权限」一模一样，
    # 客户端会据此不再重连，于是 auth 恢复了通道也不会自己回来
    codes = FakeUserCodes()
    codes.error = UserCodesUnavailable("auth 不可达")
    service, _connections = _service(codes=codes)

    with pytest.raises(UserCodesUnavailable):
        await service.authenticate(_token())


async def test_a_deactivated_account_fails_the_handshake_as_rejected() -> None:
    # ⚠ 停用不是「auth 不可达」：归成后者，客户端会按 1013 无休止地重连
    codes = FakeUserCodes()
    codes.error = AccountUnusable("账号已停用")
    service, _connections = _service(codes=codes)

    with pytest.raises(AuthenticationRejected):
        await service.authenticate(_token())


async def test_reauth_for_a_deactivated_account_drops_all_topics() -> None:
    # ⚠ 换票被拒还留着老码的话，停用的人能在这条连接上一直收到令牌到期为止
    codes = FakeUserCodes()
    service, connections = _service(codes=codes)
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )
    codes.error = AccountUnusable("账号已停用")

    await service.dispatch(connection, {"action": "reauth", "token": _token()})

    assert (
        sent[-1]["type"],
        connection.codes,
        await connections.subscribers("opcua:1"),
    ) == (TYPE_ERROR, frozenset(), ())


async def test_reauth_does_not_extend_expiry_when_revoke_fails() -> None:
    """退订越权主题失败时，不得提前延长连接有效期或通知期限更新。"""
    registry = FakeRegistry()
    service, connections = _service(registry=registry)
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )
    original_expiry = connection.expires_at
    connection.credential_changed.clear()

    async def broken_denied(**_kwargs: object) -> frozenset[str]:
        raise OperationalError("SELECT", {}, ConnectionError("pg gone"))

    registry.denied_topics = broken_denied  # type: ignore[method-assign]  # 测试注入
    newer, _claims = _codec().issue(
        subject=USER,
        token_type="access",
        ttl_s=960,
    )
    _GRANTED[USER] = frozenset({"other:x"})

    await service.dispatch(
        connection, {"action": "reauth", "token": newer, "req_id": "ra1"}
    )

    assert sent[-1]["type"] == TYPE_ERROR
    assert sent[-1]["code"] == DependencyUnavailable.code
    assert connection.expires_at == original_expiry
    assert not connection.credential_changed.is_set()
    assert await connections.subscribers("opcua:1") == (connection,)


async def test_reauth_foreign_deactivated_token_keeps_current_session() -> None:
    """传入其他已停用用户的合法令牌时，必须直接拒绝且不清空当前连接订阅。"""

    class SelectiveUserCodes(FakeUserCodes):
        async def codes_of(self, user_id: uuid.UUID) -> frozenset[str]:
            if str(user_id) != USER:
                raise AccountUnusable("他人账号已停用")
            return await super().codes_of(user_id)

    service, connections = _service(codes=SelectiveUserCodes())
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )
    foreign_token, _claims = _codec().issue(
        subject=str(uuid.uuid4()), token_type="access", ttl_s=900
    )

    await service.dispatch(
        connection,
        {"action": "reauth", "token": foreign_token, "req_id": "rb1"},
    )

    assert sent[-1]["type"] == TYPE_ERROR
    assert sent[-1]["code"] == AuthenticationRejected.code
    assert connection.codes == frozenset({"opcua:view"})
    assert await connections.subscribers("opcua:1") == (connection,)
    assert not any(item.get("event") == "unsubscribed" for item in sent)


async def test_short_ttl_access_token_scales_reauth_lead_below_ttl() -> None:
    """短 TTL 令牌（<= 60s）的换票提前量必须小于有效期，避免建连即触发风暴。"""
    service, _connections = _service()
    issued_at = utcnow().replace(microsecond=0)
    raw, _claims = _codec().issue(
        subject=USER, token_type="access", ttl_s=60, now=issued_at
    )
    _GRANTED[USER] = frozenset({"opcua:view"})

    handshake = await service.authenticate(raw)

    async def discard(_message: dict[str, object]) -> None:
        return None

    connection = await service.open(
        handshake, send=discard, send_frame=_discard_frame
    )

    assert handshake.reauth_lead_s == 30.0
    assert not needs_reauth(connection, now=issued_at)
    assert needs_reauth(connection, now=issued_at + timedelta(seconds=30))


def test_expiry_and_reauth_windows() -> None:
    _service_unused, _connections = _service()
    now = utcnow()

    async def send(_message: dict[str, object]) -> None:
        return None

    async def send_frame(_frame: str) -> None:
        return None

    connection = Connection(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        codes=frozenset(),
        expires_at=now + timedelta(seconds=REAUTH_LEAD_S - 1),
        send=send,
        send_frame=send_frame,
    )
    assert needs_reauth(connection, now=now)
    assert not is_expired(connection, now=now)
    assert is_expired(connection, now=connection.expires_at)


async def test_a_forged_token_is_rejected() -> None:
    service, _connections = _service()
    forged = JwtCodec(
        signing_key="another-secret-0123456789abcdefgh",
        verification_keys=("another-secret-0123456789abcdefgh",),
        issuer="auth-server",
    )
    raw, _claims = forged.issue(subject=USER, token_type="access", ttl_s=900)
    with pytest.raises(AuthenticationRejected):
        await service.authenticate(raw)


def _handshake() -> Handshake:
    return Handshake(
        user_id=uuid.UUID(USER),
        codes=frozenset(),
        expires_at=utcnow() + timedelta(minutes=15),
    )


async def _discard_frame(_frame: str) -> None:
    return None


async def test_a_failed_connected_frame_leaves_nothing_registered() -> None:
    # ⚠ 对端在 accept 后立刻断开时，发 connected 那一帧就抛。此时收发循环的
    # finally 还没进去，登记只能由 open 自己收回，否则永远占着匿名名额
    service, connections = _service()

    async def send(_message: dict[str, object]) -> None:
        raise ConnectionError("peer gone")

    with pytest.raises(ConnectionError):
        await service.open(_handshake(), send=send, send_frame=_discard_frame)
    assert await connections.all_connections() == ()


async def test_a_cancelled_connected_frame_is_still_rolled_back() -> None:
    # ⚠ 取消域在每个挂起点重新送达：表锁被占着时，没有屏蔽的摘除断在抢锁上
    service, connections = _service()
    is_sending = asyncio.Event()

    async def send(_message: dict[str, object]) -> None:
        is_sending.set()
        await asyncio.Event().wait()

    async def open_until_cancelled() -> None:
        with anyio.move_on_after(0.02):
            await service.open(
                _handshake(), send=send, send_frame=_discard_frame
            )

    async with asyncio.TaskGroup() as group:
        group.create_task(open_until_cancelled())
        await is_sending.wait()
        async with connections._lock:
            await asyncio.sleep(0.05)
    assert await connections.all_connections() == ()
