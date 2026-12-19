"""实例的生命周期：增删改查与起停。

⚠ 事务边界在这里，不在 FastAPI 依赖里。起停实例是**外部 IO**（bind 端口、
读证书、建地址空间），database-standard 明令禁止把它放进事务——一次起不来的
实例会把数据库连接连同它的锁一起占住整个超时窗口。

因此每个动作的形状都是：短事务读 → 事务外做 IO → 短事务写回状态。
"""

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
    """点名的端口必须在池内且没人占。

    ⚠ 池外一律拒绝、不静默换一个：池外端口没有容器映射，上位机连不上，
    而实例状态会显示「运行中」——最难排查的一类故障。

    Args: wanted, pool, taken。
    """
    if wanted not in pool:
        raise PortUnavailable(
            f"端口 {wanted} 不在部署声明的池内"
            f"（{pool[0]}-{pool[-1]}），换一个池内的端口"
        )
    if wanted in taken:
        raise PortUnavailable(f"端口 {wanted} 已被别的实例占用")
    return wanted


class InstanceService:
    """实例面的业务与事务边界。"""

    def __init__(
        self,
        *,
        database: Database,
        supervisor: InstanceSupervisor,
        advertised_host: str | None,
        realtime: RealtimeClient,
    ) -> None:
        """按数据库与实例管理器装配。

        Args: database, supervisor, advertised_host, realtime。
        """
        self._database = database
        self._supervisor = supervisor
        self._advertised_host = advertised_host
        self._host = advertised_host or socket.gethostname()
        self._realtime = realtime
        self._fallback_locks: dict[uuid.UUID, asyncio.Lock] = {}

    def _operation_lock(self, instance_id: uuid.UUID) -> asyncio.Lock:
        """优先复用 supervisor 的实例操作锁，测试替身缺省时回退本地锁。

        Args: instance_id。
        """
        provider = getattr(self._supervisor, "operation_lock", None)
        if callable(provider):
            lock = provider(instance_id)
            if isinstance(lock, asyncio.Lock):
                return lock
        return self._fallback_locks.setdefault(instance_id, asyncio.Lock())

    async def list_instances(
        self, *, keyword: str | None, page: PageParams
    ) -> Page[InstanceOut]:
        """分页列出实例。

        Args: keyword, page。
        """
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
        # ⚠ 端口探活在事务之外：探活是 IO，放进事务会让连接陪着它等
        items = list(
            await asyncio.gather(
                *(self._present(row, counts.get(row.id, 0)) for row in rows)
            )
        )
        return Page[InstanceOut](
            items=items, page=page.page, size=page.size, total=total
        )

    async def get_instance(self, instance_id: uuid.UUID) -> InstanceOut:
        """取实例详情。

        Args: instance_id。
        """
        async with self._database.session() as session:
            row = await self._require(session, instance_id)
            node_count = await node_crud.count_of_instance(session, row.id)
        return await self._present(row, node_count)

    async def create_instance(self, payload: InstanceCreateIn) -> InstanceOut:
        """建实例并从池里分配端口。

        ⚠ 池满一律拒绝，不挑池外端口顶上：池外端口没有容器映射，
        上位机连不上而实例状态显示「运行中」（不变式 6）。

        Args: payload。
        """
        async with self._database.session() as session:
            # ⚠ 咨询锁串行容量校验与自动端口分配，防并发越限或撞同端口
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
        # ⚠ 登记在事务**之外**：它是一次跨服务调用，放事务里会让一次 hub
        # 抖动把数据库连接一起占住（database-standard.md 禁事务内做外部 IO）。
        # 失败不抛——降级方向是「少一个实时通道」，不是「建不了实例」。
        await self._realtime.declare(created.id)
        return created

    async def update_instance(
        self, instance_id: uuid.UUID, payload: InstanceUpdateIn
    ) -> InstanceOut:
        """改实例配置。要重启才生效的改动会把实例置成待重启。

        ⚠ 保存成功不等于已生效。差异由出参的 `pending_fields` 逐项列出——
        接口不会假装改完就生效了（CONTEXT.md §6）。

        Args: instance_id, payload。
        """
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
        """删实例。在跑就先停——事务外停，再进事务删。

        Args: instance_id。
        """
        async with self._operation_lock(instance_id):
            async with self._database.session() as session:
                await self._require(session, instance_id)
            await self._supervisor.stop(instance_id)
            async with self._database.session() as session:
                row = await self._require(session, instance_id)
                await instance_crud.delete(session, row)
            await self._remove_pki(instance_id)
        # ⚠ 注销放在删除**之后**且不抛：删了实例而主题还在，留下的是一个谁也
        # 推不到、却仍可被订阅的空主题——这条按 at-least-once 处理，失败只记
        # 日志。反过来「先注销再删」更糟：删除若失败，实例还在而主题没了。
        await self._realtime.revoke(instance_id)

    async def _remove_pki(self, instance_id: uuid.UUID) -> None:
        """删除已注销实例的本地证书与私钥；失败记告警不阻断删除。

        Args: instance_id。
        """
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
        """起实例。

        Args: instance_id。
        """
        async with self._operation_lock(instance_id):
            spec = await self._load_spec(instance_id)
            _, is_created = await self._supervisor.launch(spec)
            # ⚠ 已在跑就没重建服务器，库里的新配置并未生效，待重启标记不能清
            return await self._settle(
                instance_id, desired="running", is_rebuilt=is_created
            )

    async def stop_instance(self, instance_id: uuid.UUID) -> InstanceActionOut:
        """停实例。

        Args: instance_id。
        """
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
        """重启实例，让待重启的配置生效。

        Args: instance_id。
        """
        async with self._operation_lock(instance_id):
            spec = await self._load_spec(instance_id)
            await self._supervisor.restart(spec)
            return await self._settle(
                instance_id, desired="running", is_rebuilt=True
            )

    async def port_pool(self) -> PortPoolOut:
        """端口池占用情况。"""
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
        """进程启动时拉起标了自启的实例。

        ⚠ 一台起不来不能挡住其余的：逐台兜异常并记日志，而不是让整个进程
        因为某个实例的端口被别人占了就起不来。
        """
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
        """把期望状态写回，并以端口实况回答「到底在不在跑」。

        Args: instance_id, desired, is_rebuilt（这次是否按库里的配置新建了
            服务器；只有新建了才能清待重启标记）。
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
            # ⚠ 库行已消失时立刻停掉刚拉起的服务器，防止遗留孤儿端口监听
            await self._supervisor.stop(instance_id)
            raise

    async def _record_autostart(
        self, instance_id: uuid.UUID, running: RunningInstance
    ) -> None:
        """确认自启实例已加载配置，并保存证书信息。

        Args: instance_id, running。
        """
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
        async with self._database.session() as session:
            row = await self._require(session, instance_id)
            return await self._spec_of(session, row)

    async def _spec_of(
        self, session: AsyncSession, row: Instance
    ) -> InstanceSpec:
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
        """行 + 端口实况 → 出参。在事务之外调：探活是 IO。

        Args: row, node_count。
        """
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
        """定下这个实例用哪个端口：点名的就校验，没点名就从池里挑。

        ⚠ 「先查再插」在并发下会重复，真正防重的是 `uq_opcua_instances_port`。
        这里只负责挑与校验，冲突交给唯一约束。

        Args: session, wanted。
        """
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
        row = await instance_crud.get(
            session, instance_id, should_lock=should_lock
        )
        if row is None:
            raise InstanceNotFound("实例不存在")
        return row


def _copy_certificate(row: Instance, running: RunningInstance) -> None:
    """把服务器证书的指纹、主体与有效期末抄进行；私钥不进库（不变式 7）。

    Args: row, running。
    """
    material = running.certificate
    if material is None:
        return
    row.certificate_fingerprint = material.fingerprint_sha256
    row.certificate_subject = material.subject
    row.certificate_expires_at = material.not_valid_after


def _apply_update(row: Instance, payload: InstanceUpdateIn) -> None:
    """应用已提交的配置字段。Args: row, payload。"""
    for name, value in payload.model_dump(
        exclude_unset=True, exclude_none=True
    ).items():
        if getattr(row, name) != value:
            setattr(row, name, value)
