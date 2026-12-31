"""提供按实例隔离的在线上位机会话追踪与写值策略接入。"""

from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, cast

from asyncua import ua
from asyncua.common.utils import ServiceError
from asyncua.crypto.permission_rules import User, UserRole
from asyncua.server.internal_server import InternalServer
from asyncua.server.internal_session import InternalSession, SessionState
from asyncua.server.user_managers import UserManager

from lib.utils.timeutils import Clock, utcnow
from opcua_server.apps.instance.runtime.identity import InstanceUserManager
from opcua_server.apps.instance.runtime.native_values import NativeValuePolicy


@dataclass(frozen=True)
class SessionRecord:
    """描述一条在线上位机会话的连接与身份信息。"""

    session_id: str
    peer: str
    username: str | None
    connected_at: datetime


def format_peer(name: object) -> str:
    """将对端地址信息格式化为字符串表示。Args: name。"""
    if isinstance(name, tuple | list):
        parts = cast(tuple[object, ...], name)
        return ":".join(str(part) for part in parts)
    return str(name)


class SessionRegistry:
    """维护单个实例的在线会话登记表。"""

    def __init__(self, *, clock: Clock = utcnow) -> None:
        """按时钟初始化会话登记表。Args: clock。"""
        self._clock = clock
        self._records: dict[str, SessionRecord] = {}

    def activated(
        self, session_id: str, peer: object, username: str | None
    ) -> None:
        """登记一条已激活的在线会话。Args: session_id, peer, username。"""
        self._records[session_id] = SessionRecord(
            session_id=session_id,
            peer=format_peer(peer),
            username=username,
            connected_at=self._clock(),
        )

    def closed(self, session_id: str) -> None:
        """注销指定会话，未登记时无操作。Args: session_id。"""
        self._records.pop(session_id, None)

    def records(self) -> list[SessionRecord]:
        """按连接时间升序返回当前在线会话列表。"""
        return sorted(
            self._records.values(), key=lambda item: item.connected_at
        )

    def count(self) -> int:
        """返回当前在线会话数量。"""
        return len(self._records)


class TrackedSession(InternalSession):
    """在激活与关闭时自动维护会话登记并接入写值校验的会话对象。"""

    registry: SessionRegistry

    def activate_session(self, params: Any, peer_certificate: Any) -> Any:
        """完成会话鉴权后登记在线会话。Args: params, peer_certificate。"""
        own = cast(Any, self)
        manager = own.iserver.user_manager
        identity = (
            manager.identity_for(self)
            if isinstance(manager, InstanceUserManager)
            else None
        )
        if (
            isinstance(manager, InstanceUserManager)
            and own.state == SessionState.Created
            and identity is None
        ):
            raise ServiceError(ua.StatusCodes.BadUserAccessDenied)
        parent = cast(Any, super())
        result = parent.activate_session(params, peer_certificate)
        session_id = str(cast(object, own.session_id))
        peer: object = own.name
        username = (
            identity.name if identity is not None else cast(User, own.user).name
        )
        self.registry.activated(session_id, peer, username)
        return result

    async def close_session(self, delete_subs: bool = True) -> None:
        """注销在线会话并关闭会话连接。Args: delete_subs。"""
        own = cast(Any, self)
        self.registry.closed(str(cast(object, own.session_id)))
        parent = cast(Any, super())
        await parent.close_session(delete_subs)

    async def write(self, params: Any) -> list[ua.StatusCode]:
        """执行节点写值校验并返回逐项写入状态。Args: params。"""
        bounded = cast(ua.WriteParameters, params)
        user = cast(User | None, cast(Any, self).user)
        policy = NativeValuePolicy(self._read_attribute)
        rejected = [
            policy.rejection(item, user) for item in bounded.NodesToWrite
        ]
        accepted = [
            item
            for item, rejection in zip(
                bounded.NodesToWrite, rejected, strict=True
            )
            if rejection is None
        ]
        parent = cast(Any, super())
        written = iter(
            cast(
                list[ua.StatusCode],
                await parent.write(replace(bounded, NodesToWrite=accepted)),
            )
        )
        return [
            result if result is not None else next(written)
            for result in rejected
        ]

    def _read_attribute(
        self, node_id: ua.NodeId, attribute: ua.AttributeIds
    ) -> ua.DataValue:
        """读取指定节点的属性值。Args: node_id, attribute。"""
        return cast(
            ua.DataValue,
            cast(Any, self).iserver.aspace.read_attribute_value(
                node_id, attribute
            ),
        )


class TrackingInternalServer(InternalServer):
    """创建带会话追踪能力的内部服务端对象。"""

    def __init__(
        self,
        registry: SessionRegistry,
        user_manager: UserManager | None = None,
    ) -> None:
        """按会话登记表与用户管理器初始化内部服务端。

        Args: registry, user_manager。
        """
        manager = (
            user_manager if user_manager is not None else InstanceUserManager()
        )
        super().__init__(user_manager=manager)
        self.registry = registry

    def create_session(
        self,
        name: object,
        user: User | None = None,
        external: bool = False,
    ) -> TrackedSession:
        """创建绑定当前登记表的会话对象。Args: name, user, external。"""
        own = cast(Any, self)
        session = TrackedSession(
            self,
            own.aspace,
            own.subscription_service,
            name,
            user=user if user is not None else User(role=UserRole.Anonymous),
            external=external,
        )
        session.registry = self.registry
        return session
