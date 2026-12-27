"""提供实时连接的握手鉴权、动作分派与凭据复核服务。"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from lib.auth import JwtCodec, TokenError
from lib.errors import AppError, DependencyUnavailable
from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from realtime_hub.apps.channel.errors import SubscriptionDenied
from realtime_hub.apps.channel.services.auth_client import (
    AccountUnusable,
    UserCodeSourceProtocol,
)
from realtime_hub.apps.channel.services.connections import (
    AnonymousQuota,
    CloseFn,
    Connection,
    ConnectionRegistry,
    GrantedTopic,
    SendFn,
    SendFrameFn,
)
from realtime_hub.apps.channel.services.grants import (
    PublicGrantRegistry,
    ticket_fingerprint,
)
from realtime_hub.apps.channel.services.journal import SubscriptionJournal
from realtime_hub.apps.channel.services.registry import TopicRegistry

_logger = get_logger("realtime.session")

ACCESS_TYPE = "access"  # 访问令牌类型标识

ACTION_SUBSCRIBE = "subscribe"  # 订阅动作名
ACTION_UNSUBSCRIBE = "unsubscribe"  # 退订动作名
ACTION_REAUTH = "reauth"  # 换票动作名

TYPE_ACK = "ack"  # 确认信封类型
TYPE_ERROR = "error"  # 错误信封类型
TYPE_SYSTEM = "system"  # 系统信封类型

CLOSE_TOKEN_EXPIRED = 4001  # 凭据过期关闭码
CLOSE_PUBLIC_GRANT_REVOKED = 4003  # 匿名授权失效关闭码
CLOSE_ANONYMOUS_QUOTA = 4029  # 匿名名额已满关闭码

REAUTH_LEAD_S = 60  # 默认换票提前秒数


def reauth_lead_for(lifetime_s: float) -> float:
    """计算给定有效时长对应的换票提前秒数。Args: lifetime_s。"""
    return min(float(REAUTH_LEAD_S), max(0.0, lifetime_s) / 2.0)


PUBLIC_ALIAS_PREFIX = "public:"  # 匿名主题别名前缀


def public_alias(ticket: str) -> str:
    """生成匿名票据对应的对外主题别名。Args: ticket。"""
    return f"{PUBLIC_ALIAS_PREFIX}{ticket}"


@dataclass(frozen=True)
class PublicAccess:
    """封装匿名访问相关的授权、名额与有效期配置。"""

    grants: PublicGrantRegistry
    quota: AnonymousQuota
    ttl_s: int


@dataclass(frozen=True)
class SessionDeps:
    """封装会话服务所需的协作依赖。"""

    codec: JwtCodec
    codes: UserCodeSourceProtocol
    registry: TopicRegistry
    connections: ConnectionRegistry
    journal: SubscriptionJournal
    public: PublicAccess


@dataclass(frozen=True)
class Handshake:
    """表示握手鉴权通过后的连接身份与期限信息。"""

    user_id: uuid.UUID | None
    codes: frozenset[str]
    expires_at: datetime
    grant: GrantedTopic | None = None
    reauth_lead_s: float = float(REAUTH_LEAD_S)


class SessionService:
    """处理实时连接的鉴权、订阅、换票与退订语义。"""

    def __init__(self, deps: SessionDeps) -> None:
        """初始化会话服务协作依赖。Args: deps。"""
        self._codec = deps.codec
        self._codes = deps.codes
        self._registry = deps.registry
        self._connections = deps.connections
        self._journal = deps.journal
        self._grants = deps.public.grants
        self._quota = deps.public.quota
        self._public_ttl_s = deps.public.ttl_s

    def _decode_access_claims(
        self, token: str
    ) -> tuple[uuid.UUID, datetime, float]:
        """解码访问令牌并提取用户标识、到期时间与提前量。Args: token。"""
        try:
            claims = self._codec.decode(token, expected_type=ACCESS_TYPE)
        except TokenError as error:
            raise AuthenticationRejected(str(error)) from error
        lifetime_s = (claims.expires_at - claims.issued_at).total_seconds()
        return (
            _as_uuid(claims.subject),
            claims.expires_at,
            reauth_lead_for(lifetime_s),
        )

    async def authenticate(self, token: str) -> Handshake:
        """校验访问令牌并获取用户有效权限码。Args: token。"""
        user_id, expires_at, lead_s = self._decode_access_claims(token)
        try:
            codes = await self._codes.codes_of(user_id)
        except AccountUnusable as error:
            raise AccountRejected(str(error)) from error
        return Handshake(
            user_id=user_id,
            codes=codes,
            expires_at=expires_at,
            reauth_lead_s=lead_s,
        )

    async def authenticate_public(self, ticket: str) -> Handshake:
        """校验匿名票据并返回对应的单主题握手信息。Args: ticket。"""
        fingerprint = ticket_fingerprint(ticket)
        topic = await self._grants.resolve_hash(fingerprint)
        if topic is None:
            raise PublicGrantRejected("公开链接无效或已被撤回")
        return Handshake(
            user_id=None,
            codes=frozenset(),
            expires_at=utcnow() + timedelta(seconds=self._public_ttl_s),
            grant=GrantedTopic(
                ticket_hash=fingerprint,
                alias=public_alias(ticket),
                topic=topic,
            ),
            reauth_lead_s=reauth_lead_for(self._public_ttl_s),
        )

    def has_room(self, handshake: Handshake) -> bool:
        """判断握手请求当前是否有可用连接名额。Args: handshake。"""
        return self._connections.has_room(handshake.grant, self._quota)

    async def open(
        self,
        handshake: Handshake,
        *,
        send: SendFn,
        send_frame: SendFrameFn,
        close: CloseFn | None = None,
    ) -> Connection:
        """注册已鉴权连接并发送就绪事件。

        Args: handshake, send, send_frame, close。
        """
        connection = Connection(
            id=uuid.uuid4(),
            user_id=handshake.user_id,
            codes=handshake.codes,
            expires_at=handshake.expires_at,
            send=send,
            send_frame=send_frame,
            grant=handshake.grant,
            reauth_lead_s=handshake.reauth_lead_s,
            close=close,
        )
        is_added = self._connections.add(connection, quota=self._quota)
        if not is_added:
            raise AnonymousQuotaExceeded("公开链接的并发连接数已达上限")
        try:
            await send(
                {
                    "type": TYPE_SYSTEM,
                    "event": "connected",
                    "connection_id": str(connection.id),
                    "reauth_before": handshake.expires_at.isoformat(),
                }
            )
        except BaseException:
            self._connections.remove(connection.id)
            raise
        return connection

    async def close(self, connection_id: uuid.UUID) -> None:
        """注销连接并清理其订阅记录。Args: connection_id。"""
        self._connections.remove(connection_id)
        await self._journal.forget_all(connection_id)

    async def dispatch(
        self, connection: Connection, message: dict[str, Any]
    ) -> None:
        """分发客户端控制消息并返回确认或错误帧。Args: connection, message。"""
        action = message.get("action")
        req_id = message.get("req_id")
        topic = message.get("topic")
        try:
            await self._apply(connection, action, topic, message)
        except AppError as error:
            await _send_error(connection, req_id, error.code, str(error))
            return
        except Exception as error:
            await _reply_unavailable(connection, req_id, action, error)
            return
        await connection.send(
            {"type": TYPE_ACK, "req_id": req_id, "action": action}
        )

    async def _apply(
        self,
        connection: Connection,
        action: object,
        topic: object,
        message: dict[str, Any],
    ) -> None:
        """根据动作类型执行对应会话操作。

        Args: connection, action, topic, message。
        """
        if action == ACTION_REAUTH:
            await self._reauth(connection, message.get("token"))
            return
        if not isinstance(topic, str) or not topic:
            raise BadRequest("缺少 topic")
        if action == ACTION_SUBSCRIBE:
            await self._subscribe(connection, topic)
            return
        if action == ACTION_UNSUBSCRIBE:
            await self._unsubscribe(connection, topic)
            return
        raise BadRequest(f"不认识的动作：{action!r}")

    async def _subscribe(self, connection: Connection, topic: str) -> None:
        """鉴权并订阅指定主题。Args: connection, topic。"""
        grant = connection.grant
        if grant is None:
            await self._registry.authorize(topic=topic, codes=connection.codes)
            await self._bind(connection, topic, alias=None)
            return
        if topic != grant.alias:
            raise SubscriptionDenied("公开链接只能订它自己那一个主题")
        await self._bind(connection, grant.topic, alias=grant.alias)

    async def _bind(
        self, connection: Connection, topic: str, *, alias: str | None
    ) -> None:
        """记录并绑定连接对主题的订阅关系。Args: connection, topic, alias。"""
        await self._journal.record(
            connection_id=connection.id,
            user_id=connection.user_id,
            topic=topic,
        )
        self._connections.bind(connection.id, topic, alias=alias)

    async def _unsubscribe(self, connection: Connection, topic: str) -> None:
        """取消连接对指定主题的订阅。Args: connection, topic。"""
        grant = connection.grant
        actual = (
            grant.topic if grant is not None and topic == grant.alias else topic
        )
        self._connections.unbind(connection.id, actual)
        await self._journal.forget(connection_id=connection.id, topic=actual)

    async def _reauth(self, connection: Connection, token: object) -> None:
        """刷新连接凭据并按最新权限复核订阅。Args: connection, token。"""
        if not isinstance(token, str) or not token:
            raise BadRequest("reauth 缺少 token")
        if connection.grant is not None:
            await self._reauth_public(connection, connection.grant, token)
            return
        user_id, expires_at, lead_s = self._decode_access_claims(token)
        if user_id != connection.user_id:
            raise AuthenticationRejected("reauth 的令牌不属于本连接的用户")
        try:
            codes = await self._codes.codes_of(user_id)
        except AccountUnusable as error:
            connection.codes = frozenset()
            await self.revoke_unauthorized(connection)
            raise AccountRejected(str(error)) from error
        connection.codes = connection.codes & codes
        await self.revoke_unauthorized(connection, codes=codes)
        connection.codes = codes
        connection.expires_at = expires_at
        connection.reauth_lead_s = lead_s
        connection.credential_changed.set()

    async def _reauth_public(
        self, connection: Connection, grant: GrantedTopic, ticket: str
    ) -> None:
        """校验原匿名票据并延长连接有效期。Args: connection, grant, ticket。"""
        fingerprint = ticket_fingerprint(ticket)
        if fingerprint != grant.ticket_hash:
            raise AuthenticationRejected("reauth 的票据不属于本连接")
        topic = await self._grants.resolve_hash(fingerprint)
        if topic is None or topic != grant.topic:
            raise PublicGrantRejected("公开链接无效或已被撤回")
        connection.expires_at = utcnow() + timedelta(seconds=self._public_ttl_s)
        connection.reauth_lead_s = reauth_lead_for(self._public_ttl_s)
        connection.credential_changed.set()

    async def revoke_unauthorized(
        self,
        connection: Connection,
        *,
        codes: frozenset[str] | None = None,
    ) -> int:
        """退订该连接中不再满足权限要求的主题。Args: connection, codes。"""
        if connection.grant is not None:
            return 0
        revoked = 0
        effective_codes = connection.codes if codes is None else codes
        denied = await self._registry.denied_topics(
            topics=frozenset(connection.topics), codes=effective_codes
        )
        for topic in sorted(denied):
            self._connections.unbind(connection.id, topic)
            await self._journal.forget(connection_id=connection.id, topic=topic)
            await connection.send(
                {
                    "type": TYPE_SYSTEM,
                    "event": "unsubscribed",
                    "topic": topic,
                    "reason": "permission_revoked",
                }
            )
            revoked += 1
        if revoked:
            _logger.info(
                "subscriptions_revoked",
                "权限复核后退订了部分主题",
                connection_id=str(connection.id),
                revoked=revoked,
            )
        return revoked


async def _send_error(
    connection: Connection, req_id: object, code: int, message: str
) -> None:
    """向连接发送错误信封。Args: connection, req_id, code, message。"""
    await connection.send(
        {"type": TYPE_ERROR, "req_id": req_id, "code": code, "message": message}
    )


async def _reply_unavailable(
    connection: Connection, req_id: object, action: object, error: Exception
) -> None:
    """向连接返回依赖不可用错误帧。Args: connection, req_id, action, error。"""
    try:
        await _send_error(
            connection,
            req_id,
            DependencyUnavailable.code,
            "服务暂时不可用，请稍后重试",
        )
    except Exception:
        raise error from None
    _logger.warning(
        "ws_action_failed",
        "处理客户端动作时依赖失败，已回错误帧",
        action=str(action),
        error_type=type(error).__name__,
    )


def needs_reauth(connection: Connection, *, now: datetime) -> bool:
    """判断连接是否到达应提醒换票的时刻。Args: connection, now。"""
    return now >= connection.expires_at - timedelta(
        seconds=connection.reauth_lead_s
    )


def is_expired(connection: Connection, *, now: datetime) -> bool:
    """判断连接凭据是否已过期。Args: connection, now。"""
    return now >= connection.expires_at


class AuthenticationRejected(AppError):
    """握手或换票时令牌不可用异常。"""

    code = 42006
    http_status = 401


class AccountRejected(AuthenticationRejected):
    """令牌对应账号已删除或停用异常。"""


class BadRequest(AppError):
    """客户端消息格式或参数无效异常。"""

    code = 42007
    http_status = 400


class PublicGrantRejected(AppError):
    """匿名票据无有效授权异常。"""

    code = 42008
    http_status = 403


class AnonymousQuotaExceeded(AppError):
    """匿名连接并发名额超限异常。"""

    code = 42009
    http_status = 429


def _as_uuid(raw: str) -> uuid.UUID:
    """将令牌主体字符串解析为 UUID。Args: raw。"""
    try:
        return uuid.UUID(raw)
    except ValueError as error:
        raise AuthenticationRejected("令牌主体不是合法标识") from error
