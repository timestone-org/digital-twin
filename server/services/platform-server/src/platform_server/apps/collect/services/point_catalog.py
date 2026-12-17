"""点位台账的只读面，供大屏绑定与数据台账校验。

⚠ 这是 `apps/dashboard` 那个 `PointCatalog` 协议的真实现：绑一个不存在的点位
必须当场 400 并指到字段，而不是静默放行一条永远产不出数据的绑定
（ADR-0012 决策四）。接线点是 `platform_server.container.build_container`。
⚠ 它开**自己的短事务**：调用点在大屏那侧的请求事务里，而这是一次跨功能模块
的存在性询问，共用事务会让两个模块的锁互相牵连。
"""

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
    """跨模块只读消费的点位元数据快照。"""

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
    """从本地已保存的点位配置读取类型。Args: session, source_id, point_code。"""
    result = await session.execute(
        select(CollectPoint.data_type).where(
            CollectPoint.source_id == source_id, CollectPoint.code == point_code
        )
    )
    data_type = result.scalar_one_or_none()
    return None if data_type is None else as_data_type(data_type)


class SessionSource(Protocol):
    """开一个会话的最小面。真实现是 `lib.db.Database`。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]: ...


@dataclass(frozen=True)
class DatabasePointCatalog:
    """按 `collect_points` 表作答的点位台账。"""

    sessions: SessionSource

    async def known_node_keys(
        self, node_keys: frozenset[str]
    ) -> frozenset[str]:
        """给一批 `node_key`，回其中确实存在的那些。

        Args: node_keys。
        """
        pairs = _parse(node_keys)
        if not pairs:
            return frozenset()
        async with self.sessions.session() as session:
            return await _lookup(session, pairs)


def _parse(node_keys: frozenset[str]) -> list[tuple[str, str]]:
    """把 `node_key` 拆成 `(source_id, point_code)`；拆不开的直接丢。

    ⚠ 丢掉即「不存在」，正是想要的：形状不对的 key 本来就指不到任何点位。
    Args: node_keys。
    """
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
    """查库并把命中的行拼回 `node_key`。

    Args: session, pairs。
    """
    rows = await session.execute(
        select(CollectPoint.source_id, CollectPoint.code).where(
            tuple_(CollectPoint.source_id, CollectPoint.code).in_(list(pairs))
        )
    )
    return frozenset(
        compose_node_key(source_id, code) for source_id, code in rows.all()
    )
