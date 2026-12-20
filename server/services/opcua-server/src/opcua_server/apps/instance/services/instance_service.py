"""提供 OPC UA 实例的增删改查、启停重启与端口池查询服务。"""

import asyncio
import socket
import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database, commit_before_receipt
from lib.logging import get_logger
from lib.web import Page, PageParams
from opcua_server.apps.instance.crud import instance_crud, node_crud
from opcua_server.apps.instance.errors import (
    InstanceLimitReached,
    InstanceNameTaken,
    InstanceNotFound,
    PortPoolExhausted,
    PortUnavailable,
)
from opcua_server.apps.instance.models import Instance
from opcua_server.apps.instance.runtime.instance import (
    InstanceSpec,
    RunningInstance,
    SecurityProfile,
)
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import (
    InstanceActionOut,
    InstanceCreateIn,
    InstanceOut,
    InstanceUpdateIn,
    PortPoolOut,
)
from opcua_server.apps.instance.services.integrity import flush_or_conflict
from opcua_server.apps.instance.services.node_service import (
    reconcile_node_state,
)
from opcua_server.apps.instance.services.presenter import (
    definitions_of,
    endpoint_url_of,
    to_instance_out,
)
from opcua_server.apps.instance.services.realtime import RealtimeClient

_logger = get_logger("opcua.instance_service")


def _validated_port(
    wanted: int, *, pool: tuple[int, ...], taken: frozenset[int]
) -> int:
    """校验指定端口位于端口池内且未被占用。Args: wanted, pool, taken。"""
    if wanted not in pool:
        raise PortUnavailable(
            f"端口 {wanted} 不在部署声明的池内"
            f"（{pool[0]}-{pool[-1]}），换一个池内的端口"
        )
    if wanted in taken:
        raise PortUnavailable(f"端口 {wanted} 已被别的实例占用")
    return wanted


class InstanceService:
    """提供 OPC UA 实例生命周期管理与状态查询服务。"""

    def __init__(
        self,
        *,
        database: Database,
        supervisor: InstanceSupervisor,
        advertised_host: str | None,
        realtime: RealtimeClient,
    ) -> None:
        """初始化实例服务依赖配置。

        Args: database, supervisor, advertised_host, realtime。
        """
        self._database = database
        self._supervisor = supervisor
        self._advertised_host = advertised_host
        self._host = advertised_host or socket.gethostname()
        self._realtime = realtime
        self._fallback_locks: dict[uuid.UUID, asyncio.Lock] = {}

    def _operation_lock(self, instance_id: uuid.UUID) -> asyncio.Lock:
        """获取指定实例的操作互斥句柄。Args: instance_id。"""
        provider = getattr(self._supervisor, "operation_lock", None)
        if callable(provider):
            lock = provider(instance_id)
            if isinstance(lock, asyncio.Lock):
                return lock
        return self._fallback_locks.setdefault(instance_id, asyncio.Lock())

    async def list_instances(
        self, *, keyword: str | None, page: PageParams
    ) -> Page[InstanceOut]:
        """分页查询实例列表及其运行状态。Args: keyword, page。"""
        async with self._database.session() as session:
            rows, total = await instance_crud.list_page(
                session,
                statement=instance_crud.build_query(keyword=keyword).order_by(
                    Instance.name.asc()
                ),
                offset=page.offset,
                limit=page.size,
            )
            counts = await node_crud.count_by_instances(
                session, [row.id for row in rows]
            )
        items = list(
            await asyncio.gather(
                *(self._present(row, counts.get(row.id, 0)) for row in rows)
            )
        )
        return Page[InstanceOut](
            items=items, page=page.page, size=page.size, total=total
        )

    async def get_instance(self, instance_id: uuid.UUID) -> InstanceOut:
        """查询指定实例的详情与运行状态。Args: instance_id。"""
        async with self._database.session() as session:
            row = await self._require(session, instance_id)
            node_count = await node_crud.count_of_instance(session, row.id)
        return await self._present(row, node_count)

    async def create_instance(self, payload: InstanceCreateIn) -> InstanceOut:
        """创建实例并分配可用端口。Args: payload。"""
        async with self._database.session() as session:
            await instance_crud.lock_creation(session)
            await self._guard_capacity(session, payload.name)
            row = Instance(
                name=payload.name,
                description=payload.description,
                endpoint_path=payload.endpoint_path,
                port=await self._resolve_port(session, payload.port),
                namespace_uri=payload.namespace_uri,
                security_policies=list(payload.security_policies),
                is_anonymous_allowed=payload.is_anonymous_allowed,
                is_autostart=payload.is_autostart,
                desired_state="stopped",
            )
            instance_crud.add(session, row)
            await flush_or_conflict(
                session,
                {
                    "uq_opcua_instances_name": lambda: InstanceNameTaken(
                        f"实例名 {payload.name} 已被占用"
                    ),
                    "uq_opcua_instances_port": lambda: PortUnavailable(
                        f"端口 {row.port} 已被别的实例占用"
                    ),
                },
            )
            await session.refresh(row)
            await commit_before_receipt(session)
        created = await self._present(row, 0)
        await self._realtime.declare(created.id)
        return created

    async def update_instance(
        self, instance_id: uuid.UUID, payload: InstanceUpdateIn
    ) -> InstanceOut:
        """更新实例配置并返回需重启生效的字段。Args: instance_id, payload。"""
        async with self._database.session() as session:
            row = await self._require(session, instance_id)
            _apply_update(row, payload)
            await flush_or_conflict(
                session,
                {
                    "uq_opcua_instances_name": lambda: InstanceNameTaken(
                        f"实例名 {payload.name} 已被占用"
                    )
                },
            )
            await session.refresh(row)
            node_count = await node_crud.count_of_instance(session, row.id)
        return await self._present(row, node_count)

    async def delete_instance(self, instance_id: uuid.UUID) -> None:
        """停止并删除指定实例及其关联资源。Args: instance_id。"""
        async with self._operation_lock(instance_id):
            async with self._database.session() as session:
                await self._require(session, instance_id)
            await self._supervisor.stop(instance_id)
            async with self._database.session() as session:
                row = await self._require(session, instance_id)
                await instance_crud.delete(session, row)
            await self._remove_pki(instance_id)
        await self._realtime.revoke(instance_id)

    async def _remove_pki(self, instance_id: uuid.UUID) -> None:
        """清理已删除实例对应的证书与私钥文件。Args: instance_id。"""
        try:
            await self._supervisor.remove_certificate(instance_id)
        except OSError as error:
            _logger.warning(
                "opcua_pki_cleanup_failed",
                "实例已删除，但证书与私钥文件清理失败",
                instance_id=str(instance_id),
                error_type=type(error).__name__,
            )

    async def start_instance(self, instance_id: uuid.UUID) -> InstanceActionOut:
        """启动指定实例并返回当前运行状态。Args: instance_id。"""
        async with self._operation_lock(instance_id):
            spec = await self._load_spec(instance_id)
            _, is_created = await self._supervisor.launch(spec)
            return await self._settle(
                instance_id, desired="running", is_rebuilt=is_created
            )

    async def stop_instance(self, instance_id: uuid.UUID) -> InstanceActionOut:
        """停止指定实例并返回当前运行状态。Args: instance_id。"""
        async with self._operation_lock(instance_id):
            async with self._database.session() as session:
                await self._require(session, instance_id)
            await self._supervisor.stop(instance_id)
            return await self._settle(
                instance_id, desired="stopped", is_rebuilt=False
            )

    async def restart_instance(
        self, instance_id: uuid.UUID
    ) -> InstanceActionOut:
        """重启指定实例以应用待生效配置。Args: instance_id。"""
        async with self._operation_lock(instance_id):
            spec = await self._load_spec(instance_id)
            await self._supervisor.restart(spec)
            return await self._settle(
                instance_id, desired="running", is_rebuilt=True
            )

    async def port_pool(self) -> PortPoolOut:
        """查询端口池及实例容量占用情况。"""
        allocator = self._supervisor.ports
        async with self._database.session() as session:
            occupied = await instance_crud.taken_ports(session)
            count = await instance_crud.count_all(session)
        pool_set = set(allocator.pool)
        used = len(occupied & pool_set)
        total = len(allocator.pool)
        free = [port for port in allocator.pool if port not in occupied]
        return PortPoolOut(
            free_ports=free,
            total=total,
            used=used,
            available=len(free),
            max_instances=self._supervisor.max_instances,
            instance_count=count,
        )

    async def autostart(self) -> None:
        """启动所有配置为自动启动的实例。"""
        async with self._database.session() as session:
            rows = await instance_crud.autostart_set(session)
            instance_ids = [row.id for row in rows]
        for instance_id in instance_ids:
            try:
                async with self._operation_lock(instance_id):
                    spec = await self._load_spec(instance_id)
                    running, is_rebuilt = await self._supervisor.launch(spec)
                    if is_rebuilt:
                        await self._record_autostart(instance_id, running)
            except InstanceNotFound:
                continue
            except Exception as error:
                _logger.error(
                    "opcua_autostart_failed",
                    "自启实例失败",
                    instance_id=str(instance_id),
                    reason=type(error).__name__,
                )

    async def _settle(
        self, instance_id: uuid.UUID, *, desired: str, is_rebuilt: bool
    ) -> InstanceActionOut:
        """同步实例期望状态并核对实际运行状态。

        Args: instance_id, desired, is_rebuilt。
        """
        running = self._supervisor.find(instance_id)
        is_running = running is not None and await running.is_listening()
        try:
            async with self._database.session() as session:
                row = await self._require(
                    session, instance_id, should_lock=True
                )
                row.desired_state = desired
                if is_running and is_rebuilt:
                    await reconcile_node_state(session, row, running)
                if running is not None:
                    _copy_certificate(row, running)
                await session.flush()
                return InstanceActionOut(
                    id=row.id,
                    is_running=is_running,
                    desired_state=row.desired_state,
                    endpoint_url=endpoint_url_of(row, self._host, running),
                )
        except InstanceNotFound:
            await self._supervisor.stop(instance_id)
            raise

    async def _record_autostart(
        self, instance_id: uuid.UUID, running: RunningInstance
    ) -> None:
        """同步自启实例的节点状态与证书摘要。Args: instance_id, running。"""
        try:
            async with self._database.session() as session:
                row = await self._require(
                    session, instance_id, should_lock=True
                )
                await reconcile_node_state(session, row, running)
                _copy_certificate(row, running)
        except InstanceNotFound:
            await self._supervisor.stop(instance_id)
            raise

    async def _load_spec(self, instance_id: uuid.UUID) -> InstanceSpec:
        """加载指定实例的运行规格配置。Args: instance_id。"""
        async with self._database.session() as session:
            row = await self._require(session, instance_id)
            return await self._spec_of(session, row)

    async def _spec_of(
        self, session: AsyncSession, row: Instance
    ) -> InstanceSpec:
        """根据实例与节点记录构造运行规格。Args: session, row。"""
        nodes = await node_crud.list_of_instance(session, row.id)
        return InstanceSpec(
            instance_id=row.id,
            name=row.name,
            advertised_host=self._advertised_host,
            port=row.port,
            namespace_uri=row.namespace_uri,
            endpoint_path=row.endpoint_path.removeprefix("/"),
            nodes=definitions_of(list(nodes)),
            security=SecurityProfile(
                allow_anonymous=row.is_anonymous_allowed,
                allow_insecure_transport="NoSecurity" in row.security_policies,
                secure_policies=tuple(
                    name
                    for name in row.security_policies
                    if name != "NoSecurity"
                ),
            ),
        )

    async def _present(self, row: Instance, node_count: int) -> InstanceOut:
        """结合运行状态构造实例对外视图。Args: row, node_count。"""
        running = self._supervisor.find(row.id)
        is_running = running is not None and await running.is_listening()
        return to_instance_out(
            row,
            running=running,
            is_running=is_running,
            node_count=node_count,
            host=self._host,
        )

    async def _guard_capacity(self, session: AsyncSession, name: str) -> None:
        """校验实例名称唯一性与数量上限。Args: session, name。"""
        if await instance_crud.get_by_name(session, name) is not None:
            raise InstanceNameTaken(f"实例名 {name} 已被占用")
        if await instance_crud.count_all(session) >= (
            self._supervisor.max_instances
        ):
            raise InstanceLimitReached(
                f"已达实例数上限 {self._supervisor.max_instances}"
            )

    async def _resolve_port(
        self, session: AsyncSession, wanted: int | None
    ) -> int:
        """校验指定端口或自动分配一个空闲端口。Args: session, wanted。"""
        taken = await instance_crud.taken_ports(session)
        pool = self._supervisor.ports.pool
        if wanted is not None:
            return _validated_port(wanted, pool=pool, taken=taken)
        for port in pool:
            if port not in taken:
                return port
        raise PortPoolExhausted(f"端口池 {len(pool)} 个端口已全部占用")

    @staticmethod
    async def _require(
        session: AsyncSession,
        instance_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> Instance:
        """获取指定实例记录，不存在时抛出异常。

        Args: session, instance_id, should_lock。
        """
        row = await instance_crud.get(
            session, instance_id, should_lock=should_lock
        )
        if row is None:
            raise InstanceNotFound("实例不存在")
        return row


def _copy_certificate(row: Instance, running: RunningInstance) -> None:
    """将运行实例的证书摘要同步至实例记录。Args: row, running。"""
    material = running.certificate
    if material is None:
        return
    row.certificate_fingerprint = material.fingerprint_sha256
    row.certificate_subject = material.subject
    row.certificate_expires_at = material.not_valid_after


def _apply_update(row: Instance, payload: InstanceUpdateIn) -> None:
    """将请求中的非空配置字段更新至实例记录。Args: row, payload。"""
    for name, value in payload.model_dump(
        exclude_unset=True, exclude_none=True
    ).items():
        if getattr(row, name) != value:
            setattr(row, name, value)
