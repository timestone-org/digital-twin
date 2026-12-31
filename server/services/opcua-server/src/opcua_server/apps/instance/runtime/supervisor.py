"""管理进程内多个 OPC UA 实例的生命周期、数量上限与故障隔离。"""

from __future__ import annotations

import asyncio
import weakref
from typing import TYPE_CHECKING
from uuid import UUID

from lib.logging import get_logger
from opcua_server.apps.instance.errors import (
    InstanceLimitReached,
    InstanceNotFound,
)
from opcua_server.apps.instance.runtime.instance import (
    InstanceSpec,
    RunningInstance,
)
from opcua_server.apps.instance.runtime.pki import PkiStore
from opcua_server.apps.instance.runtime.ports import PortAllocator
from opcua_server.apps.instance.runtime.valuewatch import OnValueChange

if TYPE_CHECKING:
    from opcua_server.apps.instance.runtime.identity import IdentityDirectory

_logger = get_logger("opcua.supervisor")
_OPERATION_LOCK_PRUNE_LIMIT = 256  # 操作锁清理阈值


class InstanceSupervisor:
    """管理进程内所有运行实例的启停、查询与资源回收。"""

    def __init__(
        self,
        *,
        ports: PortAllocator,
        pki: PkiStore,
        max_instances: int,
        on_value_change: OnValueChange | None = None,
        identity_directory: IdentityDirectory | None = None,
    ) -> None:
        """按端口池、证书存储与实例上限初始化管理器。

        Args: ports, pki, max_instances, on_value_change, identity_directory。
        """
        self._ports = ports
        self._identity_directory = identity_directory
        self._pki = pki
        self._max_instances = max_instances
        self._on_value_change = on_value_change
        self._instances: dict[UUID, RunningInstance] = {}
        self._locks: weakref.WeakValueDictionary[UUID, asyncio.Lock] = (
            weakref.WeakValueDictionary()
        )
        self._operation_locks: dict[UUID, asyncio.Lock] = {}
        self._starting: set[UUID] = set()

    async def read_certificate_der(self, instance_id: UUID) -> bytes:
        """读取指定实例已安装的公开证书。Args: instance_id。"""
        return await self._pki.read_certificate_der(instance_id)

    async def remove_certificate(self, instance_id: UUID) -> None:
        """清理已删除实例的证书与私钥文件。Args: instance_id。"""
        await self._pki.remove(instance_id)

    @property
    def ports(self) -> PortAllocator:
        """返回当前使用的端口分配器。"""
        return self._ports

    @property
    def max_instances(self) -> int:
        """返回单进程允许运行的最大实例数。"""
        return self._max_instances

    def running_ids(self) -> list[UUID]:
        """返回当前持有实例的标识列表。"""
        return sorted(self._instances, key=str)

    def count(self) -> int:
        """返回当前运行中的实例数量。"""
        return len(self._instances)

    def get(self, instance_id: UUID) -> RunningInstance:
        """获取指定实例，不存在时报错。Args: instance_id。"""
        found = self._instances.get(instance_id)
        if found is None:
            raise InstanceNotFound("实例不存在或未在本进程运行")
        return found

    def find(self, instance_id: UUID) -> RunningInstance | None:
        """查找指定实例，不存在时返回空。Args: instance_id。"""
        return self._instances.get(instance_id)

    async def start(self, spec: InstanceSpec) -> RunningInstance:
        """按规格启动实例，超限或端口不可用时报错。Args: spec。"""
        instance, _ = await self.launch(spec)
        return instance

    async def launch(self, spec: InstanceSpec) -> tuple[RunningInstance, bool]:
        """启动实例并返回实例对象及本次是否实际新建运行。Args: spec。"""
        async with self._lock_of(spec.instance_id):
            existing = self._instances.get(spec.instance_id)
            if existing is not None:
                return existing, False
            return await self._start_locked(spec), True

    async def restart(self, spec: InstanceSpec) -> RunningInstance:
        """按新规格停止并重新启动指定实例。Args: spec。"""
        async with self._lock_of(spec.instance_id):
            await self._stop_locked(spec.instance_id)
            return await self._start_locked(spec)

    async def stop(self, instance_id: UUID) -> None:
        """停止指定实例并归还端口，未运行时无操作。Args: instance_id。"""
        async with self._lock_of(instance_id):
            await self._stop_locked(instance_id)

    def operation_lock(self, instance_id: UUID) -> asyncio.Lock:
        """获取指定实例的操作串行锁。Args: instance_id。"""
        if len(self._operation_locks) > _OPERATION_LOCK_PRUNE_LIMIT:
            self._operation_locks = {
                key: lock
                for key, lock in self._operation_locks.items()
                if lock.locked() or key in self._instances
            }
        return self._operation_locks.setdefault(instance_id, asyncio.Lock())

    def _lock_of(self, instance_id: UUID) -> asyncio.Lock:
        """获取指定实例的启停串行锁。Args: instance_id。"""
        lock = self._locks.get(instance_id)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[instance_id] = lock
        return lock

    async def _start_locked(self, spec: InstanceSpec) -> RunningInstance:
        """在持有实例锁的前提下启动实例并校验上限。Args: spec。"""
        if len(self._instances) + len(self._starting) >= self._max_instances:
            raise InstanceLimitReached(
                f"已达单进程实例数上限 {self._max_instances}"
            )
        self._starting.add(spec.instance_id)
        try:
            return await self._build(spec)
        finally:
            self._starting.discard(spec.instance_id)

    async def _build(self, spec: InstanceSpec) -> RunningInstance:
        """分配端口、启动实例并登记运行状态，失败时归还端口。Args: spec。"""
        self._ports.reserve(spec.instance_id, spec.port)
        instance = RunningInstance(
            spec,
            pki=self._pki,
            on_value_change=self._on_value_change,
            identity_directory=self._identity_directory,
        )
        try:
            await instance.start()
        except BaseException:
            self._ports.release(spec.instance_id)
            raise
        self._instances[spec.instance_id] = instance
        return instance

    async def _stop_locked(self, instance_id: UUID) -> None:
        """在持有实例锁的前提下停止实例并归还端口。Args: instance_id。"""
        instance = self._instances.pop(instance_id, None)
        if instance is None:
            return
        try:
            await instance.stop()
        finally:
            self._ports.release(instance_id)

    async def stop_all(self) -> None:
        """停止所有受管实例并隔离单实例关停异常。"""
        instance_ids = self.running_ids()
        results = await asyncio.gather(
            *(self.stop(instance_id) for instance_id in instance_ids),
            return_exceptions=True,
        )
        for instance_id, result in zip(instance_ids, results, strict=True):
            if isinstance(result, BaseException):
                _logger.error(
                    "opcua_instance_stop_failed",
                    "实例关停失败",
                    instance_id=str(instance_id),
                    reason=type(result).__name__,
                )
