"""运行参数覆盖记录的数据访问操作。"""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.runtime_params.catalog import ParamValue
from platform_server.apps.runtime_params.models import RuntimeParamOverride


@dataclass(frozen=True)
class OverrideWrite:
    """运行参数覆盖写入的数据快照。"""

    section: str
    key: str
    value: ParamValue
    previous: ParamValue
    actor: str
    actor_name: str | None
    updated_at: datetime


async def list_section(
    session: AsyncSession, section: str
) -> list[RuntimeParamOverride]:
    """查询指定分组下的全部覆盖记录。Args: session, section。"""
    rows = await session.execute(
        select(RuntimeParamOverride)
        .where(RuntimeParamOverride.section == section)
        .order_by(RuntimeParamOverride.key)
        .execution_options(populate_existing=True)
    )
    return list(rows.scalars().all())


async def write_time(session: AsyncSession) -> datetime:
    """获取当前事务写入时间戳。Args: session。"""
    result = await session.execute(select(func.now()))
    return result.scalar_one()


async def upsert(session: AsyncSession, write: OverrideWrite) -> None:
    """新增或更新单项运行参数覆盖记录。Args: session, write。"""
    name_at = write.updated_at if write.actor_name is not None else None
    statement = (
        insert(RuntimeParamOverride)
        .values(
            section=write.section,
            key=write.key,
            value_json=write.value,
            previous_value_json=write.previous,
            updated_by=write.actor,
            updated_by_name=write.actor_name,
            updated_by_name_at=name_at,
            updated_at=write.updated_at,
        )
        .on_conflict_do_update(
            index_elements=[
                RuntimeParamOverride.section,
                RuntimeParamOverride.key,
            ],
            set_={
                "value_json": write.value,
                "previous_value_json": write.previous,
                "updated_by": write.actor,
                "updated_by_name": write.actor_name,
                "updated_by_name_at": name_at,
                "updated_at": write.updated_at,
            },
        )
    )
    await session.execute(statement)


async def remove(session: AsyncSession, *, section: str, key: str) -> None:
    """删除指定运行参数的覆盖记录。Args: session, section, key。"""
    await session.execute(
        delete(RuntimeParamOverride).where(
            RuntimeParamOverride.section == section,
            RuntimeParamOverride.key == key,
        )
    )


async def remove_section(session: AsyncSession, section: str) -> None:
    """删除指定分组下的全部覆盖记录。Args: session, section。"""
    await session.execute(
        delete(RuntimeParamOverride).where(
            RuntimeParamOverride.section == section
        )
    )
