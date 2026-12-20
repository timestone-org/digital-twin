"""提供 opc.tcp 端口池的分配、复用、查询与归还能力。"""

from uuid import UUID

from opcua_server.apps.instance.errors import PortPoolExhausted


class PortAllocator:
    """管理进程内按实例记账的端口分配表。"""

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

    def taken(self) -> frozenset[int]:
        """返回当前已被占用的端口集合。"""
        return frozenset(self._by_instance.values())

    def assigned(self, instance_id: UUID) -> int | None:
        """返回指定实例当前分配到的端口，未分配时返回空。Args: instance_id。"""
        return self._by_instance.get(instance_id)

    def reserve(self, instance_id: UUID, preferred: int | None = None) -> int:
        """为实例分配或复用端口。Args: instance_id, preferred。"""
        existing = self._by_instance.get(instance_id)
        if existing is not None:
            return existing
        port = self._pick(instance_id, preferred)
        self._by_instance[instance_id] = port
        return port

    def release(self, instance_id: UUID) -> None:
        """归还指定实例占用的端口，未占用时无操作。Args: instance_id。"""
        self._by_instance.pop(instance_id, None)

    def _pick(self, instance_id: UUID, preferred: int | None) -> int:
        """为实例挑选可用端口，无可用端口时报错。

        Args: instance_id, preferred。
        """
        if preferred is not None:
            return self._take_preferred(instance_id, preferred)
        free = [port for port in self._pool if port not in self.taken()]
        if not free:
            raise PortPoolExhausted(
                f"端口池已用尽（共 {len(self._pool)} 个），无法再创建实例"
            )
        return free[0]

    def _take_preferred(self, instance_id: UUID, preferred: int) -> int:
        """按指定端口为实例分配占用，不可用时报错。

        Args: instance_id, preferred。
        """
        if not self.contains(preferred):
            raise PortPoolExhausted(
                f"端口 {preferred} 不在端口池内，容器没有把它映射出去"
            )
        holder = self._holder_of(preferred)
        if holder is not None and holder != instance_id:
            raise PortPoolExhausted(f"端口 {preferred} 已被另一个实例占用")
        return preferred

    def _holder_of(self, port: int) -> UUID | None:
        """查询占用指定端口的实例标识。Args: port。"""
        for instance_id, taken in self._by_instance.items():
            if taken == port:
                return instance_id
        return None
