"""实例数据访问。"""

from datetime import timedelta
from uuid import UUID

from sqlalchemy import Select, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import LIKE_ESCAPE, CrudBase, escape_like
from opcua_server.apps.instance.models import Instance

SORTABLE = {
    "name": Instance.name,
    "port": Instance.port,
    "created_at": Instance.created_at,
}
DEFAULT_ORDER = (Instance.name.asc(),)
# 实例创建事务级咨询锁键，串行容量校验与自动端口分配，避免并发越限或误报 409
_CREATE_INSTANCE_LOCK_KEY = 5_715_141_635_493_023_315


class InstanceCrud(CrudBase[Instance]):
    """`opcua_instances` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(Instance)

    async def lock_creation(self, session: AsyncSession) -> None:
        """在当前事务内获取实例创建咨询锁，事务结束自动释放。Args: session。"""
        await session.execute(
            select(func.pg_advisory_xact_lock(_CREATE_INSTANCE_LOCK_KEY))
        )

    async def get(
        self,
        session: AsyncSession,
        entity_id: UUID,
        *,
        should_lock: bool = False,
    ) -> Instance | None:
        """读取实例，可在配置事务内锁定父行。

        Args: session, entity_id, should_lock。
        """
        return await session.get(
            Instance, entity_id, with_for_update=should_lock
        )

    async def touch_address_space(
        self, session: AsyncSession, instance_id: UUID
    ) -> None:
        """在节点配置事务内推进分页版本。Args: session, instance_id。"""
        await session.flush()
        await session.execute(
            update(Instance)
            .where(Instance.id == instance_id)
            .values(
                updated_at=func.greatest(
                    func.clock_timestamp(),
                    Instance.updated_at + timedelta(microseconds=1),
                )
            )
            .execution_options(synchronize_session=False)
        )

    async def get_by_name(
        self, session: AsyncSession, name: str
    ) -> Instance | None:
        """按实例名取实例。名称唯一，是人在页面上指认它的方式。

        Args: session, name。
        """
        result = await session.execute(
            select(Instance).where(Instance.name == name)
        )
        return result.scalars().one_or_none()

    async def get_by_port(
        self, session: AsyncSession, port: int
    ) -> Instance | None:
        """按端口取实例。端口唯一——它是实例之间唯一的硬隔离。

        Args: session, port。
        """
        result = await session.execute(
            select(Instance).where(Instance.port == port)
        )
        return result.scalars().one_or_none()

    async def taken_ports(self, session: AsyncSession) -> frozenset[int]:
        """已被占用的端口集合，供 service 层从池里挑一个空的。

        ⚠ 这只是「挑」的依据，不是并发下的保证：真正防重复的是
        `uq_opcua_instances_port`。先查再插在并发下必然重复。

        Args: session。
        """
        result = await session.execute(select(Instance.port))
        return frozenset(result.scalars().all())

    async def all_ids(self, session: AsyncSession) -> list[UUID]:
        """全部实例的 id。主题对账要拿它比对 hub 那边的清单。

        ⚠ 不分页：实例数由 max_instances 顶着（默认 16），而对账要的是全集——
        分页会让调用方写一段翻页循环，翻到一半实例又变了。

        Args: session。
        """
        result = await session.execute(select(Instance.id))
        return list(result.scalars().all())

    async def count_all(self, session: AsyncSession) -> int:
        """实例总数，用于判定是否已达单进程上限。

        Args: session。
        """
        result = await session.execute(
            select(func.count()).select_from(Instance)
        )
        return int(result.scalar_one())

    async def autostart_set(self, session: AsyncSession) -> list[Instance]:
        """开机自启的实例，进程启动时按它拉起。

        Args: session。
        """
        result = await session.execute(
            select(Instance)
            .where(Instance.is_autostart)
            .order_by(Instance.name.asc())
        )
        return list(result.scalars().all())

    @staticmethod
    def build_query(*, keyword: str | None) -> Select[tuple[Instance]]:
        """按关键字构造列表查询。

        Args: keyword。
        """
        statement = select(Instance)
        if keyword:
            pattern = f"%{escape_like(keyword.lower())}%"
            statement = statement.where(
                func.lower(Instance.name).like(pattern, escape=LIKE_ESCAPE)
            )
        return statement


instance_crud = InstanceCrud()
