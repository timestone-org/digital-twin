"""提供点位台账的只读查询能力。"""

from collections.abc import Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.collect.models import CollectPoint
from platform_server.apps.collect.protocols import DataType, as_data_type
from timeseries import InvalidNodeKey, compose_node_key, split_node_key


@dataclass(frozen=True)
class PointSpec:
    """跨模块消费的点位元数据快照。"""

    node_key: str
    source_id: UUID
    code: str
    name: str
    data_type: DataType
    unit: str
    archive_enabled: bool


async def read_point_specs(
    session: AsyncSession, node_keys: Sequence[str]
) -> dict[str, PointSpec]:
    """批量读取已保存点位的只读元数据。Args: session, node_keys。"""
    pairs = _parse(frozenset(node_keys))
    if not pairs:
        return {}
    rows = await session.execute(
        select(
            CollectPoint.source_id,
            CollectPoint.code,
            CollectPoint.name,
            CollectPoint.data_type,
            CollectPoint.unit,
            CollectPoint.archive_enabled,
        ).where(
            tuple_(CollectPoint.source_id, CollectPoint.code).in_(list(pairs))
        )
    )
    found: dict[str, PointSpec] = {}
    for source_id, code, name, data_type, unit, archive_enabled in rows.all():
        key = compose_node_key(source_id, code)
        found[key] = PointSpec(
            node_key=key,
            source_id=source_id,
            code=code,
            name=name,
            data_type=as_data_type(data_type),
            unit=unit or "",
            archive_enabled=bool(archive_enabled),
        )
    return found


async def configured_data_type(
    session: AsyncSession, source_id: UUID, point_code: str
) -> DataType | None:
    """读取点位配置的数据类型。Args: session, source_id, point_code。"""
    result = await session.execute(
        select(CollectPoint.data_type).where(
            CollectPoint.source_id == source_id, CollectPoint.code == point_code
        )
    )
    data_type = result.scalar_one_or_none()
    return None if data_type is None else as_data_type(data_type)


class SessionSource(Protocol):
    """异步数据库会话创建协议。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """创建异步数据库会话上下文。"""
        ...


@dataclass(frozen=True)
class DatabasePointCatalog:
    """基于数据库查询的点位台账实现。"""

    sessions: SessionSource

    async def known_node_keys(
        self, node_keys: frozenset[str]
    ) -> frozenset[str]:
        """筛选并返回已存在的点位标识集合。Args: node_keys。"""
        pairs = _parse(node_keys)
        if not pairs:
            return frozenset()
        async with self.sessions.session() as session:
            return await _lookup(session, pairs)


def _parse(node_keys: frozenset[str]) -> list[tuple[str, str]]:
    """将点位标识集合拆解为数据源与编码对。Args: node_keys。"""
    pairs: list[tuple[str, str]] = []
    for node_key in sorted(node_keys):
        try:
            source_id, point_code = split_node_key(node_key)
        except InvalidNodeKey:
            continue
        pairs.append((str(source_id), point_code))
    return pairs


async def _lookup(
    session: AsyncSession, pairs: Sequence[tuple[str, str]]
) -> frozenset[str]:
    """查询数据库并返回命中的点位标识集合。Args: session, pairs。"""
    rows = await session.execute(
        select(CollectPoint.source_id, CollectPoint.code).where(
            tuple_(CollectPoint.source_id, CollectPoint.code).in_(list(pairs))
        )
    )
    return frozenset(
        compose_node_key(source_id, code) for source_id, code in rows.all()
    )
