"""验证 WebSocket 会话握手、订阅授权、换票与断连清理契约。"""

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
    AccountUnusable,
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
from sqlalchemy.exc import OperationalError
from starlette.websockets import WebSocketDisconnect

from lib.auth import JwtCodec
from lib.errors import DependencyUnavailable
from lib.utils.timeutils import utcnow

SECRET = "unit-test-secret-0123456789abcdef"  # 测试签名密钥
USER = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 测试用户标识


class FakeJournal:
    """将订阅记录保存在内存中的假账本。"""

    def __init__(self) -> None:
        """初始化内存订阅记录。"""
        self.recorded: list[tuple[str, str]] = []
        self.users: list[str] = []

    async def record(self, *, connection_id, user_id, topic) -> None:
        """记录一条订阅关系。Args: connection_id, user_id, topic。"""
        self.recorded.append((str(connection_id), topic))
        self.users.append(str(user_id))

    async def forget(self, *, connection_id, topic) -> None:
        """移除指定连接的单条订阅记录。Args: connection_id, topic。"""
        self.recorded = [
            item
            for item in self.recorded
            if item != (str(connection_id), topic)
        ]

    async def forget_all(self, connection_id) -> None:
        """移除指定连接的全部订阅记录。Args: connection_id。"""
        self.recorded = [
            item for item in self.recorded if item[0] != str(connection_id)
        ]


class FakeRegistry:
    """仅认可单一主题与权限码的假主题注册表。"""

    def __init__(self, *, topic: str = "opcua:1", code: str = "opcua:view"):
        """初始化允许的主题与权限码。Args: topic, code。"""
        self.topic = topic
        self.code = code
        self.denied_calls = 0

    async def authorize(self, *, topic: str, codes: frozenset[str]) -> str:
        """校验给定权限码是否允许订阅指定主题。Args: topic, codes。"""
        if topic != self.topic:
            raise SubscriptionDenied("未登记")
        if self.code not in codes:
            raise SubscriptionDenied("码不够")
        return self.code

    async def denied_topics(
        self, *, topics: frozenset[str], codes: frozenset[str]
    ) -> frozenset[str]:
        """返回给定主题集合中无权订阅的主题。Args: topics, codes。"""
        self.denied_calls += 1
        if self.code in codes:
            return frozenset(topic for topic in topics if topic != self.topic)
        return topics


class FakeGrants:
    """按票据映射主题的假公开授权表。"""

    def __init__(self, granted: dict[str, str] | None = None) -> None:
        """初始化票据到主题的授权映射。Args: granted。"""
        self.granted = granted or {}

    async def resolve_hash(self, ticket_hash: str) -> str | None:
        """按票据指纹查询对应的授权主题。Args: ticket_hash。"""
        for ticket, topic in self.granted.items():
            if ticket_fingerprint(ticket) == ticket_hash:
                return topic
        return None

    async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
        """返回仍有效的票据指纹及其主题。Args: ticket_hashes。"""
        return {
            ticket_fingerprint(ticket): topic
            for ticket, topic in self.granted.items()
            if ticket_fingerprint(ticket) in ticket_hashes
        }


def _codec() -> JwtCodec:
    """构造测试用令牌编解码器。"""
    return JwtCodec(
        signing_key=SECRET, verification_keys=(SECRET,), issuer="auth-server"
    )


_GRANTED: dict[str, frozenset[str]] = {}  # 模拟认证服务授予用户的权限码映射


class FakeUserCodes:
    """按用户返回预设权限码或抛出异常的假数据源。"""

    def __init__(self) -> None:
        """初始化可注入的异常状态。"""
        self.error: Exception | None = None

    async def codes_of(self, user_id: object) -> frozenset[str]:
        """返回指定用户的权限码集合或抛出预设异常。Args: user_id。"""
        if self.error is not None:
            raise self.error
        return _GRANTED.get(str(user_id), frozenset())


def _service(
    registry: FakeRegistry | None = None,
    codes: FakeUserCodes | None = None,
    grants: FakeGrants | None = None,
    quota: AnonymousQuota | None = None,
) -> tuple[SessionService, ConnectionRegistry]:
    """构造测试用会话服务与连接注册表。Args: registry, codes, grants, quota。"""
    connections = ConnectionRegistry()
    service = SessionService(
        SessionDeps(
            codec=_codec(),
            codes=codes or FakeUserCodes(),
            registry=registry or FakeRegistry(),  # type: ignore[arg-type]  # 结构相同的假件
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
    """签发测试访问令牌并登记模拟授权。Args: codes, ttl_s, subject。"""
    raw, _claims = _codec().issue(
        subject=subject, token_type="access", ttl_s=ttl_s
    )
    _GRANTED[subject] = frozenset(codes)
    return raw


async def _open(
    service: SessionService,
) -> tuple[Connection, list[dict[str, object]]]:
    """完成认证并打开测试会话连接。Args: service。"""
    sent: list[dict[str, object]] = []

    async def send(message: dict[str, object]) -> None:
        """记录下行 JSON 消息。Args: message。"""
        sent.append(message)

    async def send_frame(frame: str) -> None:
        """解析并记录下行文本帧。Args: frame。"""
        sent.append(json.loads(frame))

    handshake = await service.authenticate(_token())
    connection = await service.open(handshake, send=send, send_frame=send_frame)
    return connection, sent


async def test_handshake_yields_the_subject_and_its_codes() -> None:
    """验证握手认证返回主体标识与对应权限码。"""
    service, _connections = _service()
    handshake = await service.authenticate(_token(codes=("opcua:view", "a:b")))
    assert str(handshake.user_id) == USER
    assert handshake.codes == frozenset({"opcua:view", "a:b"})


async def test_open_announces_when_the_client_must_reauth() -> None:
    """验证打开连接会推送含换票截止时间的连接事件。"""
    service, _connections = _service()
    _connection, sent = await _open(service)
    assert sent[0]["type"] == TYPE_SYSTEM
    assert sent[0]["event"] == "connected"
    assert "reauth_before" in sent[0]


async def test_subscribe_binds_the_connection_and_acks() -> None:
    """验证合法订阅会绑定连接并返回确认消息。"""
    service, connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1", "req_id": "c1"}
    )
    assert sent[-1] == {"type": TYPE_ACK, "req_id": "c1", "action": "subscribe"}
    assert connections.subscribers("opcua:1") == (connection,)


async def test_a_denied_subscribe_only_returns_an_error_frame() -> None:
    """验证订阅被拒时仅返回错误消息且不绑定连接。"""
    service, connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:404"}
    )
    assert sent[-1]["type"] == TYPE_ERROR
    assert connections.subscribers("opcua:404") == ()


class BrokenRegistry(FakeRegistry):
    """鉴权时模拟数据库故障的假主题注册表。"""

    async def authorize(self, **_kwargs: object) -> str:
        """抛出数据库操作异常。Args: _kwargs。"""
        raise OperationalError("SELECT 1", {}, ConnectionError("pg gone"))


async def test_a_db_blip_on_subscribe_is_an_error_frame_not_a_disconnect() -> (
    None
):
    """验证订阅阶段依赖故障仅返回错误消息。"""
    service, connections = _service(registry=BrokenRegistry())
    connection, sent = await _open(service)

    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1", "req_id": "c"}
    )

    assert (
        sent[-1]["type"],
        sent[-1]["code"],
        sent[-1]["req_id"],
        connections.subscribers("opcua:1"),
    ) == (TYPE_ERROR, DependencyUnavailable.code, "c", ())


async def test_a_failed_journal_write_leaves_no_live_subscription() -> None:
    """验证订阅记录失败时不会保留有效订阅。"""
    service, connections = _service()
    connection, sent = await _open(service)

    async def broken_record(**_kwargs: object) -> None:
        """模拟订阅记账失败。Args: _kwargs。"""
        raise OperationalError("INSERT", {}, ConnectionError("pg gone"))

    service._journal.record = broken_record  # type: ignore[method-assign]  # 测试注入

    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )

    assert (sent[-1]["type"], connections.subscribers("opcua:1")) == (
        TYPE_ERROR,
        (),
    )


async def test_an_unknown_action_is_a_client_error_not_a_disconnect() -> None:
    """验证未知动作返回错误消息而不断开连接。"""
    service, _connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(connection, {"action": "explode"})
    assert sent[-1]["type"] == TYPE_ERROR


async def test_subscribe_without_a_topic_is_rejected() -> None:
    """验证缺少主题的订阅请求被拒绝。"""
    service, _connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(connection, {"action": "subscribe"})
    assert sent[-1]["type"] == TYPE_ERROR


async def test_unsubscribe_is_idempotent() -> None:
    """验证退订未订阅主题保持幂等并返回确认。"""
    service, connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "unsubscribe", "topic": "opcua:1"}
    )
    assert sent[-1]["type"] == TYPE_ACK
    assert connections.subscribers("opcua:1") == ()


async def test_reauth_replaces_the_codes_and_the_deadline() -> None:
    """验证换票成功后更新连接权限码与有效期。"""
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
    """验证换票降权后移除不再具备权限的订阅并通知客户端。"""
    service, connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )
    await service.dispatch(
        connection, {"action": "reauth", "token": _token(codes=("other:x",))}
    )
    assert connections.subscribers("opcua:1") == ()
    revoked = [item for item in sent if item.get("event") == "unsubscribed"]
    assert len(revoked) == 1
    assert revoked[0]["reason"] == "permission_revoked"


async def test_a_peer_leaving_mid_action_stays_a_clean_disconnect() -> None:
    """验证动作执行中途对端断开时保留断开异常语义。"""
    service, _connections = _service()
    connection, _sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )
    is_gone: list[bool] = []

    async def send(_message: dict[str, object]) -> None:
        """首次抛出断开异常、后续抛出已关闭异常。Args: _message。"""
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
    """验证换票复核只发起一次批量主题鉴权查询。"""
    registry = FakeRegistry()
    service, _connections = _service(registry=registry)
    connection, _sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )

    await service.dispatch(connection, {"action": "reauth", "token": _token()})

    assert registry.denied_calls == 1


async def test_reauth_with_another_users_token_is_rejected() -> None:
    """验证使用其他用户令牌换票被拒绝。"""
    service, _connections = _service()
    connection, sent = await _open(service)
    other, _claims = _codec().issue(
        subject=str(uuid.uuid4()), token_type="access", ttl_s=900
    )
    await service.dispatch(connection, {"action": "reauth", "token": other})
    assert sent[-1]["type"] == TYPE_ERROR


async def test_reauth_without_a_token_is_rejected() -> None:
    """验证缺少令牌的换票请求被拒绝。"""
    service, _connections = _service()
    connection, sent = await _open(service)
    await service.dispatch(connection, {"action": "reauth"})
    assert sent[-1]["type"] == TYPE_ERROR


async def test_permissions_come_from_auth_not_from_the_token() -> None:
    """验证握手权限码仅取自认证服务而不信任令牌载荷。"""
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
    """验证嵌入会话令牌沿用认证权限码并保留短有效期。"""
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
    """验证无授权用户握手后得到空权限集合。"""
    service, _connections = _service()
    stranger = "3fa85f64-5717-4562-b3fc-2c963f66af00"
    _GRANTED.pop(stranger, None)
    raw, _claims = _codec().issue(
        subject=stranger, token_type="access", ttl_s=900
    )
    assert (await service.authenticate(raw)).codes == frozenset()


async def test_auth_being_unreachable_fails_the_handshake_closed() -> None:
    """验证认证服务不可达时握手抛出不可用异常。"""
    codes = FakeUserCodes()
    codes.error = UserCodesUnavailable("auth 不可达")
    service, _connections = _service(codes=codes)

    with pytest.raises(UserCodesUnavailable):
        await service.authenticate(_token())


async def test_a_deactivated_account_fails_the_handshake_as_rejected() -> None:
    """验证停用账号握手抛出认证拒绝异常。"""
    codes = FakeUserCodes()
    codes.error = AccountUnusable("账号已停用")
    service, _connections = _service(codes=codes)

    with pytest.raises(AuthenticationRejected):
        await service.authenticate(_token())


async def test_reauth_for_a_deactivated_account_drops_all_topics() -> None:
    """验证换票检测到账号停用时清空权限码并解绑全部主题。"""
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
        connections.subscribers("opcua:1"),
    ) == (TYPE_ERROR, frozenset(), ())


async def test_reauth_does_not_extend_expiry_when_revoke_fails() -> None:
    """验证退订越权主题失败时不延长连接有效期。"""
    registry = FakeRegistry()
    service, connections = _service(registry=registry)
    connection, sent = await _open(service)
    await service.dispatch(
        connection, {"action": "subscribe", "topic": "opcua:1"}
    )
    original_expiry = connection.expires_at
    connection.credential_changed.clear()

    async def broken_denied(**_kwargs: object) -> frozenset[str]:
        """模拟批量主题校验失败。Args: _kwargs。"""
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
    assert connections.subscribers("opcua:1") == (connection,)


async def test_reauth_foreign_deactivated_token_keeps_current_session() -> None:
    """验证传入他人停用令牌时仅拒绝请求且保留当前会话订阅。"""

    class SelectiveUserCodes(FakeUserCodes):
        """对非当前测试用户模拟账号停用的假权限源。"""

        async def codes_of(self, user_id: uuid.UUID) -> frozenset[str]:
            """非当前用户抛出停用异常，其余委托父类。Args: user_id。"""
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
    assert connections.subscribers("opcua:1") == (connection,)
    assert not any(item.get("event") == "unsubscribed" for item in sent)


async def test_short_ttl_access_token_scales_reauth_lead_below_ttl() -> None:
    """验证短有效期令牌的换票提前量小于有效期。"""
    service, _connections = _service()
    issued_at = utcnow().replace(microsecond=0)
    raw, _claims = _codec().issue(
        subject=USER, token_type="access", ttl_s=60, now=issued_at
    )
    _GRANTED[USER] = frozenset({"opcua:view"})

    handshake = await service.authenticate(raw)

    async def discard(_message: dict[str, object]) -> None:
        """丢弃待发送的 JSON 消息。Args: _message。"""
        return None  # noqa: RET501

    connection = await service.open(
        handshake, send=discard, send_frame=_discard_frame
    )

    assert handshake.reauth_lead_s == 30.0
    assert not needs_reauth(connection, now=issued_at)
    assert needs_reauth(connection, now=issued_at + timedelta(seconds=30))


def test_expiry_and_reauth_windows() -> None:
    """验证连接到期与换票窗口判定逻辑。"""
    _service_unused, _connections = _service()
    now = utcnow()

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
        expires_at=now + timedelta(seconds=REAUTH_LEAD_S - 1),
        send=send,
        send_frame=send_frame,
    )
    assert needs_reauth(connection, now=now)
    assert not is_expired(connection, now=now)
    assert is_expired(connection, now=connection.expires_at)


async def test_a_forged_token_is_rejected() -> None:
    """验证伪造签名的令牌无法通过认证。"""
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
    """构造测试用握手结果对象。"""
    return Handshake(
        user_id=uuid.UUID(USER),
        codes=frozenset(),
        expires_at=utcnow() + timedelta(minutes=15),
    )


async def _discard_frame(_frame: str) -> None:
    """丢弃待发送的文本帧。Args: _frame。"""
    return None  # noqa: RET501


async def test_a_failed_connected_frame_leaves_nothing_registered() -> None:
    """验证连接建立帧发送失败时不残留已注册连接。"""
    service, connections = _service()

    async def send(_message: dict[str, object]) -> None:
        """模拟发送连接确认帧失败。Args: _message。"""
        raise ConnectionError("peer gone")

    with pytest.raises(ConnectionError):
        await service.open(_handshake(), send=send, send_frame=_discard_frame)
    assert connections.all_connections() == ()


async def test_a_cancelled_connected_frame_is_still_rolled_back() -> None:
    """验证连接建立帧被取消时仍能回滚注册记录。"""
    service, connections = _service()
    is_sending = asyncio.Event()

    async def send(_message: dict[str, object]) -> None:
        """标记进入发送并保持挂起。Args: _message。"""
        is_sending.set()
        await asyncio.Event().wait()

    async def open_until_cancelled() -> None:
        """尝试打开连接并在超时后取消。"""
        with anyio.move_on_after(0.02):
            await service.open(
                _handshake(), send=send, send_frame=_discard_frame
            )

    async with asyncio.TaskGroup() as group:
        group.create_task(open_until_cancelled())
        await is_sending.wait()
    assert connections.all_connections() == ()


async def test_open_binds_close_callback_before_sending_connected() -> None:
    """验证打开连接在发送就绪事件前即已挂载关闭回调。"""
    service, connections = _service()
    observed_close: list[object] = []

    async def close_cb(_code: int) -> None:
        """占位关闭回调。Args: _code。"""
        return None  # noqa: RET501

    async def send(_message: dict[str, object]) -> None:
        """检查发送就绪帧时注册表连接已具备关闭回调。Args: _message。"""
        (current,) = connections.all_connections()
        observed_close.append(current.close)

    connection = await service.open(
        _handshake(), send=send, send_frame=_discard_frame, close=close_cb
    )

    assert observed_close == [close_cb]
    assert connection.close is close_cb
