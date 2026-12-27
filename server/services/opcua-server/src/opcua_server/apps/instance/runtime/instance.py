"""管理单个 OPC UA 实例的启停、监听探活与地址空间运行时操作。"""

from __future__ import annotations

import asyncio
import contextlib
import socket
from collections.abc import Generator
from dataclasses import dataclass, field
from datetime import timedelta
from typing import TYPE_CHECKING, Any, cast
from uuid import UUID

from asyncua import Server, ua

from lib.errors import AppError
from lib.logging import get_logger
from lib.utils.timeutils import Clock, to_utc, utcnow
from opcua_server.apps.instance.endpoint import endpoint_url
from opcua_server.apps.instance.errors import (
    InstanceAlreadyRunning,
    InstanceNotRunning,
    InstanceStartFailed,
    NodeIdentifierTaken,
    NodeNotFound,
    NodeNotWritable,
    NodeValueRejected,
)
from opcua_server.apps.instance.runtime.addressspace import (
    BuiltNode,
    NodeDefinition,
    add_node,
    build_nodes,
    delete_node,
    read_node_value,
    register_custom_namespace,
    rewrite_writable,
    subtree_of,
    write_node_value,
)
from opcua_server.apps.instance.runtime.identity import InstanceUserManager
from opcua_server.apps.instance.runtime.identity_server import InstanceServer
from opcua_server.apps.instance.runtime.pki import CertificateMaterial, PkiStore
from opcua_server.apps.instance.runtime.sessions import (
    SessionRecord,
    SessionRegistry,
    TrackingInternalServer,
)
from opcua_server.apps.instance.runtime.valuewatch import (
    OnValueChange,
    ValueWatcher,
)

if TYPE_CHECKING:
    from opcua_server.apps.instance.runtime.identity import IdentityDirectory

_logger = get_logger("opcua.instance")

LISTEN_PROBE_TIMEOUT_S = 1.0  # 单次探活超时（秒）
LISTEN_READY_BUDGET_S = 3.0  # 探活总预算（秒）
STOP_TIMEOUT_S = 10.0  # 停机等待上限（秒）
CERT_EXPIRY_WARNING_DAYS = 30  # 证书到期告警阈值（天）

BIND_ALL = "0.0.0.0"  # noqa: S104  # 全网卡绑定地址常量
LOOPBACK = "127.0.0.1"  # 本地回环地址


@dataclass(frozen=True)
class SecurityProfile:
    """定义实例允许的身份认证方式与端点安全策略。"""

    allow_anonymous: bool = False
    allow_username: bool = True
    allow_certificate: bool = True
    allow_insecure_transport: bool = False
    secure_policies: tuple[str, ...] = (
        "Basic256Sha256_SignAndEncrypt",
        "Basic256Sha256_Sign",
        "Aes128Sha256RsaOaep_SignAndEncrypt",
        "Aes128Sha256RsaOaep_Sign",
    )

    def policy_names(self) -> tuple[str, ...]:
        """返回实例启用的端点安全策略名称列表。"""
        insecure = ("NoSecurity",) if self.allow_insecure_transport else ()
        return tuple(dict.fromkeys((*insecure, *self.secure_policies)))


@dataclass(frozen=True)
class InstanceSpec:
    """定义单个 OPC UA 实例的启动规格与端点配置。"""

    instance_id: UUID
    name: str
    port: int
    namespace_uri: str
    endpoint_path: str = "digitaltwin"
    host: str = BIND_ALL
    nodes: tuple[NodeDefinition, ...] = field(default_factory=tuple)
    security: SecurityProfile = field(default_factory=SecurityProfile)
    advertised_host: str | None = None

    def endpoint_url(self) -> str:
        """返回供上位机连接的端点地址。"""
        return endpoint_url(
            self.advertised_host or self.host,
            self.port,
            f"/{self.endpoint_path}",
        )

    def application_uri(self) -> str:
        """返回实例的应用 URI。"""
        return f"urn:digitaltwin:opcua:{self.instance_id}"


_VANISHED_STATUS_CODES = frozenset(  # 节点不存在状态码
    {
        ua.StatusCodes.BadNodeIdUnknown,
        ua.StatusCodes.BadNodeIdInvalid,
    }
)
_UNWRITABLE_STATUS_CODES = frozenset(  # 节点不可写状态码
    {
        ua.StatusCodes.BadNotWritable,
        ua.StatusCodes.BadUserAccessDenied,
    }
)


@contextlib.contextmanager
def _vanished(identifier: str) -> Generator[None]:
    """将协议层节点读写错误转换为领域异常。Args: identifier。"""
    try:
        yield
    except ua.UaStatusCodeError as error:
        if error.code in _VANISHED_STATUS_CODES:
            raise NodeNotFound(f"节点 {identifier} 不存在于本实例") from error
        if error.code in _UNWRITABLE_STATUS_CODES:
            raise NodeNotWritable(f"节点 {identifier} 不可写") from error
        raise NodeValueRejected(
            f"节点 {identifier} 读写被 OPC UA 服务端拒绝"
        ) from error


def _probe_host(bind_host: str) -> str:
    """返回端口探活使用的目标地址。Args: bind_host。"""
    return LOOPBACK if bind_host in (BIND_ALL, "") else bind_host


def _identity_tokens(security: SecurityProfile) -> list[Any]:
    """按安全配置返回允许的用户身份令牌类型列表。Args: security。"""
    tokens: list[Any] = []
    if security.allow_anonymous:
        tokens.append(ua.AnonymousIdentityToken)
    if security.allow_username:
        tokens.append(ua.UserNameIdentityToken)
    if security.allow_certificate:
        tokens.append(ua.X509IdentityToken)
    return tokens


def _security_policies(security: SecurityProfile) -> list[Any]:
    """按安全配置返回允许的端点安全策略列表。Args: security。"""
    return [ua.SecurityPolicyType[name] for name in security.policy_names()]


def _make_watcher(
    instance_id: UUID, on_change: OnValueChange | None
) -> ValueWatcher | None:
    """按需创建节点值变化监听器。Args: instance_id, on_change。"""
    if on_change is None:
        return None
    return ValueWatcher(instance_id=instance_id, on_change=on_change)


class RunningInstance:
    """管理单个运行中 OPC UA 实例的生命周期与节点操作。"""

    def __init__(
        self,
        spec: InstanceSpec,
        *,
        pki: PkiStore,
        clock: Clock = utcnow,
        on_value_change: OnValueChange | None = None,
        identity_directory: IdentityDirectory | None = None,
    ) -> None:
        """按规格与依赖初始化实例运行对象。

        Args: spec, pki, clock, on_value_change, identity_directory。
        """
        self.spec = spec
        self._pki = pki
        self._user_manager = InstanceUserManager(
            spec.instance_id, identity_directory
        )
        self._clock = clock
        self._certificate: CertificateMaterial | None = None
        self._watcher = _make_watcher(spec.instance_id, on_value_change)
        self._registry = SessionRegistry(clock=clock)
        self._server: Server | None = None
        self._nodes: dict[str, BuiltNode] = {}
        self._node_ids: set[str] = set()
        self._structure_lock = asyncio.Lock()

    @property
    def registry(self) -> SessionRegistry:
        """返回本实例的在线会话登记表。"""
        return self._registry

    @property
    def certificate(self) -> CertificateMaterial | None:
        """返回本次启动加载的服务器证书元信息。"""
        return self._certificate

    def sessions(self) -> list[SessionRecord]:
        """返回当前在线会话记录列表。"""
        return self._registry.records()

    def node_identifiers(self) -> list[str]:
        """返回当前已构建的节点标识列表。"""
        return sorted(self._nodes)

    def node_definition(self, identifier: str) -> NodeDefinition | None:
        """读取指定已构建节点的定义。Args: identifier。"""
        built = self._nodes.get(identifier)
        return None if built is None else built.definition

    def matches_nodes(self, configured: tuple[NodeDefinition, ...]) -> bool:
        """校验当前地址空间节点是否与给定定义一致。Args: configured。"""
        return len(configured) == len(self._nodes) and all(
            node.matches(self.node_definition(node.identifier))
            for node in configured
        )

    async def start(self) -> None:
        """构建地址空间并启动实例监听，已在运行时报错。"""
        if self._server is not None:
            raise InstanceAlreadyRunning(f"实例 {self.spec.name} 已在运行")
        server: Server | None = None
        is_started = False
        try:
            server = await self._assemble()
            await server.start()
            is_started = True
            self._server = server
            if self._watcher is not None:
                await self._watcher.watch(
                    server,
                    {
                        identifier: built.handle
                        for identifier, built in self._nodes.items()
                        if built.definition.has_value()
                    },
                )
        except BaseException as error:
            await self._abort_start(server, is_started=is_started)
            if isinstance(error, AppError):
                raise
            if isinstance(error, Exception):
                reason = (
                    f"实例 {self.spec.name} 启动失败："
                    f"端口 {self.spec.port} 不可用"
                    if server is not None and not is_started
                    else f"实例 {self.spec.name} 启动失败"
                )
                raise InstanceStartFailed(reason) from error
            raise
        _logger.info(
            "opcua_instance_started",
            "实例已监听",
            instance_id=str(self.spec.instance_id),
            port=self.spec.port,
        )

    async def _abort_start(
        self, server: Server | None, *, is_started: bool
    ) -> None:
        """在启动失败或取消时清理状态并释放已分配监听资源。

        Args: server, is_started。
        """
        self._server = None
        self._nodes = {}
        self._node_ids = set()
        self._certificate = None
        if self._watcher is not None:
            with contextlib.suppress(Exception):
                await self._watcher.stop()
        if server is None:
            return
        if is_started or getattr(server, "bserver", None) is not None:
            with contextlib.suppress(Exception):
                async with asyncio.timeout(STOP_TIMEOUT_S):
                    await server.stop()

    async def _assemble(self) -> Server:
        """构造并配置带证书、安全策略与地址空间的服务端实例。"""
        server = InstanceServer(
            iserver=TrackingInternalServer(self._registry, self._user_manager)
        )
        await server.init()
        configure = cast(Any, server)
        await server.set_application_uri(self.spec.application_uri())
        configure.set_endpoint(self.spec.endpoint_url())
        if self.spec.advertised_host is not None:
            configure.socket_address = (self.spec.host, self.spec.port)
            configure.set_match_discovery_endpoint_url(False)
            configure.set_match_discovery_client_ip(False)
        configure.set_server_name(self.spec.name)
        await self._apply_certificate(server)
        configure.set_security_policy(_security_policies(self.spec.security))
        configure.set_identity_tokens(_identity_tokens(self.spec.security))
        await register_custom_namespace(server, self.spec.namespace_uri)
        self._nodes = await build_nodes(server, list(self.spec.nodes))
        self._node_ids = {
            built.definition.node_id() for built in self._nodes.values()
        }
        return server

    async def _apply_certificate(self, server: Server) -> None:
        """为实例加载服务器证书与私钥并检查到期状态。Args: server。"""
        material = await self._pki.ensure(
            self.spec.instance_id,
            application_uri=self.spec.application_uri(),
            hostname=socket.gethostname(),
        )
        loader = cast(Any, server)
        await loader.load_certificate(str(material.certificate_path))
        await loader.load_private_key(str(material.private_key_path))
        self._certificate = material
        remaining = material.not_valid_after - to_utc(self._clock())
        if remaining < timedelta(days=CERT_EXPIRY_WARNING_DAYS):
            _logger.warning(
                "opcua_server_cert_expiring",
                "服务器证书即将到期或已过期，上位机届时会拒绝连接",
                instance_id=str(self.spec.instance_id),
                expires_at=material.not_valid_after.isoformat(),
            )

    async def stop(self) -> None:
        """停止实例监听并清空运行时节点状态，未运行时无操作。"""
        server = self._server
        if server is None:
            return
        self._server = None
        self._nodes = {}
        self._node_ids = set()
        if self._watcher is not None:
            await self._watcher.stop()
        try:
            async with asyncio.timeout(STOP_TIMEOUT_S):
                await server.stop()
        except TimeoutError:
            _logger.warning(
                "opcua_instance_stop_timeout",
                "实例收尾超时，已放弃等待",
                instance_id=str(self.spec.instance_id),
            )
        _logger.info(
            "opcua_instance_stopped",
            "实例已停止",
            instance_id=str(self.spec.instance_id),
        )

    async def is_listening(
        self, timeout_s: float = LISTEN_PROBE_TIMEOUT_S
    ) -> bool:
        """探测实例监听端口当前是否可连接。Args: timeout_s。"""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + LISTEN_READY_BUDGET_S
        while True:
            probed = await self._probe_once(timeout_s)
            if probed is not None:
                return probed
            if loop.time() >= deadline:
                return False

    async def _probe_once(self, timeout_s: float) -> bool | None:
        """执行单次监听端口连通性探测。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                _, writer = await asyncio.open_connection(
                    _probe_host(self.spec.host), self.spec.port
                )
        except TimeoutError:
            return None
        except OSError:
            return False
        writer.close()
        with contextlib.suppress(OSError):
            await writer.wait_closed()
        return True

    async def add_node(self, definition: NodeDefinition) -> BuiltNode:
        """在运行中添加新节点并使其立即可访问。Args: definition。"""
        async with self._structure_lock:
            server = self._require_running()
            node_id = definition.node_id()
            if definition.identifier in self._nodes or (
                node_id in self._node_ids
            ):
                raise NodeIdentifierTaken(
                    f"标识 {definition.identifier} 在本实例内已存在"
                )
            parent = self._parent_handle(server, definition)
            node = await add_node(parent, definition)
            self._nodes[definition.identifier] = node
            self._node_ids.add(node_id)
            await self._watch_node(node)
        _logger.info(
            "opcua_node_added",
            "运行中加节点",
            instance_id=str(self.spec.instance_id),
            identifier=definition.identifier,
            node_class=definition.node_class,
        )
        return node

    def _parent_handle(self, server: Server, definition: NodeDefinition) -> Any:
        """获取新节点所属的父节点句柄。Args: server, definition。"""
        parent = definition.parent_identifier
        if parent is None:
            return server.get_objects_node()
        found = self._nodes.get(parent)
        if found is None:
            raise NodeNotFound(f"父节点 {parent} 不存在于本实例")
        return found.handle

    async def remove_node(self, identifier: str) -> None:
        """在运行中移除指定节点及其后代节点。Args: identifier。"""
        async with self._structure_lock:
            server = self._require_running()
            if identifier not in self._nodes:
                raise NodeNotFound(f"节点 {identifier} 不存在于本实例")
            removed = 0
            for target in subtree_of(self._nodes, identifier):
                node = self._nodes.pop(target)
                target_node_id = node.definition.node_id()
                self._node_ids.discard(target_node_id)
                await self._unwatch_node(node)
                try:
                    await delete_node(server, node)
                except Exception:
                    self._nodes[target] = node
                    self._node_ids.add(target_node_id)
                    await self._watch_node(node)
                    raise
                removed += 1
        _logger.info(
            "opcua_node_removed",
            "运行中删节点",
            instance_id=str(self.spec.instance_id),
            identifier=identifier,
            removed=removed,
        )

    async def _watch_node(self, node: BuiltNode) -> None:
        """将带值节点加入值变化监听。Args: node。"""
        if self._watcher is not None and node.definition.has_value():
            await self._watcher.add(node.definition.identifier, node.handle)

    async def _unwatch_node(self, node: BuiltNode) -> None:
        """将带值节点移出值变化监听。Args: node。"""
        if self._watcher is not None and node.definition.has_value():
            await self._watcher.remove(node.definition.identifier)

    def _require_running(self) -> Server:
        """返回运行中的服务端对象，未运行时报错。"""
        if self._server is None:
            raise InstanceNotRunning(f"实例 {self.spec.name} 未运行")
        return self._server

    async def set_node_writable(
        self, identifier: str, *, is_writable: bool
    ) -> None:
        """在运行中更新节点的可写状态。Args: identifier, is_writable。"""
        async with self._structure_lock:
            node = self._require_node(identifier)
            if not node.definition.has_value():
                return
            self._nodes[identifier] = await rewrite_writable(
                node, is_writable=is_writable
            )
        _logger.info(
            "opcua_node_access_rewritten",
            "运行中改节点可写位",
            instance_id=str(self.spec.instance_id),
            identifier=identifier,
            is_writable=is_writable,
        )

    async def write_value(self, identifier: str, value: object) -> object:
        """校验并写入指定节点的当前值。Args: identifier, value。"""
        node = self._require_node(identifier)
        if not node.definition.has_value() or not node.definition.is_writable:
            raise NodeNotWritable(f"节点 {identifier} 不可写")
        with _vanished(identifier):
            return await write_node_value(node, value)

    async def read_value(self, identifier: str) -> object:
        """读取指定节点的当前值。Args: identifier。"""
        value, _ = await self.read_value_with_type(identifier)
        return value

    async def read_value_with_type(
        self, identifier: str
    ) -> tuple[object, str | None]:
        """读取指定节点的当前值及其生效数据类型。Args: identifier。"""
        node = self._require_node(identifier)
        if not node.definition.has_value():
            return None, None
        with _vanished(identifier):
            return (
                await read_node_value(node),
                node.definition.effective_data_type,
            )

    def _require_node(self, identifier: str) -> BuiltNode:
        """获取运行中实例的指定节点，未运行或不存在时报错。Args: identifier。"""
        if self._server is None:
            raise InstanceNotRunning(f"实例 {self.spec.name} 未运行")
        node = self._nodes.get(identifier)
        if node is None:
            raise NodeNotFound(f"节点 {identifier} 不存在于本实例")
        return node
