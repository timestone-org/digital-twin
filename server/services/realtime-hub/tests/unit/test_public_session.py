"""验证公开链接匿名会话的别名隔离、配额、过期续期与指纹契约。"""

import inspect
import json
import uuid
from datetime import timedelta

import pytest
from realtime_hub.apps.channel.errors import SubscriptionDenied
from realtime_hub.apps.channel.services import (
    AnonymousQuota,
    AnonymousQuotaExceeded,
    AuthenticationRejected,
    Connection,
    ConnectionRegistry,
    Handshake,
    PublicAccess,
    PublicGrantRejected,
    SessionDeps,
    SessionService,
    public_alias,
    ticket_fingerprint,
)
from realtime_hub.apps.channel.services.session import (
    TYPE_ACK,
    TYPE_ERROR,
    needs_reauth,
)

from lib.auth import JwtCodec
from lib.utils.timeutils import utcnow

SECRET = "unit-test-secret-0123456789abcdef"  # 测试 JWT 密钥
TICKET = "public-ticket-1"  # 测试用公开票据
TOPIC = "dashboard:2b0f0e0e-0000-4000-8000-000000000001"  # 测试用真实主题


class FakeJournal:
    """记录订阅变更的内存账本替身。"""

    def __init__(self) -> None:
        """初始化内存记录列表。"""
        self.records: list[tuple[str, uuid.UUID | None]] = []
        self.connections: list[uuid.UUID] = []

    async def record(self, *, connection_id, user_id, topic) -> None:
        """记录一条订阅关系。Args: connection_id, user_id, topic。"""
        self.connections.append(connection_id)
        self.records.append((topic, user_id))

    async def forget(self, *, connection_id, topic) -> None:
        """移除指定连接与主题的订阅记录。Args: connection_id, topic。"""
        self.connections = [
            item for item in self.connections if item != connection_id
        ]
        self.records = [item for item in self.records if item[0] != topic]

    async def forget_all(self, connection_id) -> None:
        """清空指定连接的订阅记录。Args: connection_id。"""
        self.connections = [
            item for item in self.connections if item != connection_id
        ]
        self.records = []


class FakeGrants:
    """基于映射表的匿名授权查询替身。"""

    def __init__(self, granted: dict[str, str]) -> None:
        """保存票据到真实主题的授权映射。Args: granted。"""
        self.granted = granted

    async def resolve_hash(self, ticket_hash: str) -> str | None:
        """按票据指纹解析其授权的真实主题。Args: ticket_hash。"""
        for ticket, topic in self.granted.items():
            if ticket_fingerprint(ticket) == ticket_hash:
                return topic
        return None

    async def alive(self, ticket_hashes: frozenset[str]) -> dict[str, str]:
        """筛选仍有效的票据指纹及其主题。Args: ticket_hashes。"""
        return {
            ticket_fingerprint(ticket): topic
            for ticket, topic in self.granted.items()
            if ticket_fingerprint(ticket) in ticket_hashes
        }


class FakeRegistry:
    """禁止匿名会话调用的主题授权替身。"""

    async def authorize(self, *, topic: str, codes: frozenset[str]) -> str:
        """断言匿名会话不会触发按权限码授权。Args: topic, codes。"""
        raise AssertionError(f"匿名连接不该走按码授权那条路：{topic} {codes}")


class FakeUserCodes:
    """禁止匿名握手调用的权限码查询替身。"""

    async def codes_of(self, user_id: object) -> frozenset[str]:
        """断言匿名握手不会触发用户权限查询。Args: user_id。"""
        raise AssertionError(f"匿名握手不该去查权限码：{user_id}")


def _service(
    *,
    granted: dict[str, str] | None = None,
    quota: AnonymousQuota | None = None,
    ttl_s: int = 3600,
) -> tuple[SessionService, ConnectionRegistry, FakeJournal, FakeGrants]:
    """构建装配假依赖的会话服务及关联组件。Args: granted, quota, ttl_s。"""
    connections = ConnectionRegistry()
    journal = FakeJournal()
    grants = FakeGrants(granted or {TICKET: TOPIC})
    service = SessionService(
        SessionDeps(
            codec=JwtCodec(
                signing_key=SECRET,
                verification_keys=(SECRET,),
                issuer="auth-server",
            ),
            codes=FakeUserCodes(),
            registry=FakeRegistry(),  # type: ignore[arg-type]  # 结构相同的假件
            connections=connections,
            journal=journal,  # type: ignore[arg-type]  # 同上
            public=PublicAccess(
                grants=grants,  # type: ignore[arg-type]  # 同上
                quota=quota or AnonymousQuota(max_total=100, max_per_ticket=10),
                ttl_s=ttl_s,
            ),
        )
    )
    return service, connections, journal, grants


async def _open(
    service: SessionService, ticket: str = TICKET
) -> tuple[Connection, list[dict[str, object]]]:
    """使用票据完成匿名握手并打开连接。Args: service, ticket。"""
    sent: list[dict[str, object]] = []

    async def send(message: dict[str, object]) -> None:
        """记录发送的字典消息。Args: message。"""
        sent.append(message)

    async def send_frame(frame: str) -> None:
        """解析并记录发送的文本帧。Args: frame。"""
        sent.append(json.loads(frame))

    handshake = await service.authenticate_public(ticket)
    opened = await service.open(handshake, send=send, send_frame=send_frame)
    return opened, sent


async def _act(
    service: SessionService, connection: Connection, **message: object
) -> None:
    """向会话服务分发测试指令。Args: service, connection, message。"""
    await service.dispatch(connection, {"req_id": "r1", **message})


async def test_an_unknown_ticket_is_rejected() -> None:
    """验证未知或已撤回的票据在握手阶段被拒绝。"""
    service, _connections, _journal, _grants = _service()
    with pytest.raises(PublicGrantRejected):
        await service.authenticate_public("撤回过的票据")


async def test_a_granted_ticket_yields_an_alias_and_no_user() -> None:
    """验证已授权票据握手后仅暴露别名且不绑定用户。"""
    service, _connections, _journal, _grants = _service()
    handshake = await service.authenticate_public(TICKET)
    assert handshake.user_id is None
    assert handshake.codes == frozenset()
    assert handshake.grant is not None
    assert handshake.grant.alias == public_alias(TICKET)
    assert handshake.grant.topic == TOPIC
    assert handshake.grant.ticket_hash == ticket_fingerprint(TICKET)


async def test_an_anonymous_connection_expires_on_its_own() -> None:
    """验证匿名连接握手结果携带未来到期时间。"""
    service, _connections, _journal, _grants = _service()
    handshake = await service.authenticate_public(TICKET)
    assert handshake.expires_at > utcnow()


async def test_public_ttl_at_60s_floor_does_not_immediately_need_reauth() -> (
    None
):
    """验证最小有效期的匿名连接不会在建连瞬间要求续期。"""
    service, _connections, _journal, _grants = _service(ttl_s=60)
    connection, _sent = await _open(service)
    assert connection.reauth_lead_s == 30.0
    assert not needs_reauth(connection, now=utcnow())


async def test_subscribing_the_alias_binds_the_real_topic() -> None:
    """验证订阅别名会绑定真实主题并对外维持别名映射。"""
    service, connections, journal, _grants = _service()
    connection, sent = await _open(service)
    await _act(
        service, connection, action="subscribe", topic=public_alias(TICKET)
    )
    assert sent[-1]["type"] == TYPE_ACK
    assert connections.subscribers(TOPIC)
    assert not connections.subscribers(public_alias(TICKET))
    assert connection.outgoing_topic(TOPIC) == public_alias(TICKET)
    assert journal.records == [(TOPIC, None)]


async def test_another_tickets_alias_is_denied() -> None:
    """验证匿名连接不能订阅其他票据对应的别名。"""
    service, _connections, _journal, _grants = _service()
    connection, sent = await _open(service)
    await _act(
        service, connection, action="subscribe", topic=public_alias("别人的")
    )
    assert sent[-1]["type"] == TYPE_ERROR
    assert sent[-1]["code"] == SubscriptionDenied.code


async def test_the_real_topic_itself_is_denied() -> None:
    """验证匿名连接不能直接订阅真实主题名。"""
    service, _connections, _journal, _grants = _service()
    connection, sent = await _open(service)
    await _act(service, connection, action="subscribe", topic=TOPIC)
    assert sent[-1]["type"] == TYPE_ERROR


async def test_unsubscribing_the_alias_drops_the_real_binding() -> None:
    """验证退订别名会移除真实主题绑定与订阅记录。"""
    service, connections, journal, _grants = _service()
    connection, _sent = await _open(service)
    alias = public_alias(TICKET)
    for action in ("subscribe", "unsubscribe"):
        await _act(service, connection, action=action, topic=alias)
    assert not connections.subscribers(TOPIC)
    assert journal.records == []


async def test_the_quota_stops_one_ticket_from_eating_the_pool() -> None:
    """验证单票据配额可在接纳前阻止超出上限的新连接。"""
    service, _connections, _journal, _grants = _service(
        quota=AnonymousQuota(max_total=9, max_per_ticket=2)
    )
    await _open(service)
    await _open(service)
    handshake = await service.authenticate_public(TICKET)
    assert not inspect.iscoroutinefunction(service.has_room)
    assert not service.has_room(handshake)
    with pytest.raises(AnonymousQuotaExceeded):
        await _open(service)


async def test_a_logged_in_handshake_never_hits_the_anonymous_quota() -> None:
    """验证登录态握手不受匿名连接配额限制。"""
    service, _connections, _journal, _grants = _service(
        quota=AnonymousQuota(max_total=1, max_per_ticket=1)
    )
    await _open(service)
    logged_in = Handshake(
        user_id=uuid.uuid4(),
        codes=frozenset({"dashboard:view"}),
        expires_at=utcnow() + timedelta(minutes=15),
    )
    assert service.has_room(logged_in)


async def test_reauth_with_the_same_ticket_pushes_the_expiry_out() -> None:
    """验证使用同一有效票据续期会延长连接有效期。"""
    service, _connections, _journal, _grants = _service()
    connection, sent = await _open(service)
    connection.expires_at = utcnow() + timedelta(seconds=5)
    await _act(service, connection, action="reauth", token=TICKET)
    assert sent[-1]["type"] == TYPE_ACK
    assert connection.expires_at > utcnow() + timedelta(seconds=60)
    assert connection.credential_changed.is_set()


async def test_reauth_with_another_ticket_is_refused() -> None:
    """验证使用不同票据执行续期会被拒绝。"""
    service, _connections, _journal, _grants = _service(
        granted={TICKET: TOPIC, "另一枚": TOPIC}
    )
    connection, sent = await _open(service)
    await _act(service, connection, action="reauth", token="另一枚")
    assert sent[-1]["type"] == TYPE_ERROR
    assert sent[-1]["code"] == AuthenticationRejected.code


async def test_reauth_after_revocation_is_refused() -> None:
    """验证票据撤回后执行续期会被拒绝。"""
    service, _connections, _journal, grants = _service()
    connection, sent = await _open(service)
    grants.granted.clear()
    await _act(service, connection, action="reauth", token=TICKET)
    assert sent[-1]["type"] == TYPE_ERROR
    assert sent[-1]["code"] == PublicGrantRejected.code


async def test_reauth_after_grant_repointed_to_other_topic_is_refused() -> None:
    """验证票据授权改指其他主题后续期会被拒绝且不延长有效期。"""
    service, _connections, _journal, grants = _service()
    connection, sent = await _open(service)
    original_expiry = utcnow() + timedelta(seconds=5)
    connection.expires_at = original_expiry
    connection.credential_changed.clear()
    grants.granted[TICKET] = "dashboard:other-topic"
    await _act(service, connection, action="reauth", token=TICKET)
    assert sent[-1]["type"] == TYPE_ERROR
    assert sent[-1]["code"] == PublicGrantRejected.code
    assert connection.expires_at == original_expiry
    assert not connection.credential_changed.is_set()


async def test_permission_recheck_leaves_anonymous_subscriptions_alone() -> (
    None
):
    """验证按权限码复核不会撤销匿名连接已建立的订阅。"""
    service, _connections, _journal, _grants = _service()
    connection, _sent = await _open(service)
    await _act(
        service, connection, action="subscribe", topic=public_alias(TICKET)
    )
    assert await service.revoke_unauthorized(connection) == 0
    assert connection.topics == {TOPIC}


def test_the_fingerprint_matches_the_publisher_side_one() -> None:
    """验证票据指纹计算结果与发布端约定向量一致。"""
    assert ticket_fingerprint("dt-public-ticket") == (
        "2c00fdc19fd6fb060a890ab340b565395c6c8b18d4a1ddfb7761373d23f7dffb"
    )
