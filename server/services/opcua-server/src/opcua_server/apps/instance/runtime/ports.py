"""提供 opc.tcp 端口池的预留、复用、池范围校验与归还能力。"""

from uuid import UUID

from opcua_server.apps.instance.errors import PortPoolExhausted


class PortAllocator:
    """管理进程内按实例记账的端口预留表。"""

    def __init__(self, pool: tuple[int, ...]) -> None:
        """按可用端口池初始化分配器。Args: pool。"""
        self._pool = tuple(sorted(set(pool)))
        self._by_instance: dict[UUID, int] = {}

    @property
    def pool(self) -> tuple[int, ...]:
        """返回端口池内的全部端口。"""
        return self._pool

    def contains(self, port: int) -> bool:
        """判断指定端口是否属于端口池。Args: port。"""
        return port in self._pool

    def reserve(self, instance_id: UUID, port: int) -> int:
        """为实例预留或复用指定端口，越界或冲突时报错。

        Args: instance_id, port。
        """
        existing = self._by_instance.get(instance_id)
        if existing is not None:
            return existing
        if not self.contains(port):
            raise PortPoolExhausted(
                f"端口 {port} 不在端口池内，容器没有把它映射出去"
            )
        holder = self._holder_of(port)
        if holder is not None and holder != instance_id:
            raise PortPoolExhausted(f"端口 {port} 已被另一个实例占用")
        self._by_instance[instance_id] = port
        return port

    def release(self, instance_id: UUID) -> None:
        """归还指定实例占用的端口，未占用时无操作。Args: instance_id。"""
        self._by_instance.pop(instance_id, None)

    def _holder_of(self, port: int) -> UUID | None:
        """查询占用指定端口的实例标识。Args: port。"""
        for instance_id, taken in self._by_instance.items():
            if taken == port:
                return instance_id
        return None
