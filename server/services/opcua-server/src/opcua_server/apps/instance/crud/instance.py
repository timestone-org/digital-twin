"""提供 OPC UA 实例的数据访问能力。"""

from datetime import timedelta
from uuid import UUID

from sqlalchemy import Select, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    LIKE_ESCAPE,
    CrudBase,
    acquire_tx_lock,
    clock_now_expr,
    dialect_name_of,
    escape_like,
)
from opcua_server.apps.instance.models import Instance
from opcua_server.settings import DB_SCHEMA

SORTABLE = {  # 可排序字段
    "name": Instance.name,
    "port": Instance.port,
    "created_at": Instance.created_at,
}
DEFAULT_ORDER = (Instance.name.asc(),)  # 默认排序规则
_CREATE_INSTANCE_LOCK_KEY = "opcua:instance-creation"  # 创建互斥锁键


class InstanceCrud(CrudBase[Instance]):
    """提供实例记录的读写与查询接口。"""

    def __init__(self) -> None:
        """初始化实例数据访问对象。"""
        super().__init__(Instance)

    async def lock_creation(self, session: AsyncSession) -> None:
        """串行化当前事务内的实例创建操作。Args: session。"""
        await acquire_tx_lock(
            session, _CREATE_INSTANCE_LOCK_KEY, schema=DB_SCHEMA
        )

    async def get(
        self,
        session: AsyncSession,
        entity_id: UUID,
        *,
        should_lock: bool = False,
    ) -> Instance | None:
        """按标识读取实例，支持按需互斥锁定。

        Args: session, entity_id, should_lock。
        """
        return await session.get(
            Instance, entity_id, with_for_update=should_lock
        )

    async def touch_address_space(
        self, session: AsyncSession, instance_id: UUID
    ) -> None:
        """更新实例地址空间的变更时间戳。Args: session, instance_id。"""
        await session.flush()
        next_at = (
            Instance.updated_at + timedelta(microseconds=1)
            if dialect_name_of(session) == "postgresql"
            else func.date_add(
                Instance.updated_at, text("INTERVAL 1 MICROSECOND")
            )
        )
        await session.execute(
            update(Instance)
            .where(Instance.id == instance_id)
            .values(updated_at=func.greatest(clock_now_expr(session), next_at))
            .execution_options(synchronize_session=False)
        )

    async def get_by_name(
        self, session: AsyncSession, name: str
    ) -> Instance | None:
        """按名称查询实例记录。

        Args: session, name。
        """
        result = await session.execute(
            select(Instance).where(Instance.name == name)
        )
        return result.scalars().one_or_none()

    async def get_by_port(
        self, session: AsyncSession, port: int
    ) -> Instance | None:
        """按端口查询实例记录。

        Args: session, port。
        """
        result = await session.execute(
            select(Instance).where(Instance.port == port)
        )
        return result.scalars().one_or_none()

    async def taken_ports(self, session: AsyncSession) -> frozenset[int]:
        """返回当前已被占用的端口集合。

        Args: session。
        """
        result = await session.execute(select(Instance.port))
        return frozenset(result.scalars().all())

    async def all_ids(self, session: AsyncSession) -> list[UUID]:
        """返回全部实例的标识列表。

        Args: session。
        """
        result = await session.execute(select(Instance.id))
        return list(result.scalars().all())

    async def count_all(self, session: AsyncSession) -> int:
        """统计当前实例总数。

        Args: session。
        """
        result = await session.execute(
            select(func.count()).select_from(Instance)
        )
        return int(result.scalar_one())

    async def autostart_set(self, session: AsyncSession) -> list[Instance]:
        """列出配置为自动启动的全部实例。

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
        """按关键字构造实例列表查询条件。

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
