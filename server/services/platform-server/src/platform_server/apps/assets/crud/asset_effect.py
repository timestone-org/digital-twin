"""模型特效表的数据访问函数。事务边界由 service 层持有。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.assets.models.asset_effect import AssetModelEffect


@dataclass(frozen=True)
class ModelEffectWrite:
    """新建模型特效行所需的已校验数据。"""

    effect_id: uuid.UUID
    asset_id: uuid.UUID
    name: str
    description: str
    schema_version: int
    size_bytes: int
    checksum: str
    manifest_json: dict[str, Any]
    created_by: str


@dataclass(frozen=True)
class ModelEffectPatch:
    """局部更新模型特效行所需的字段，None 表示保持原值。"""

    name: str | None = None
    description: str | None = None
    schema_version: int | None = None
    size_bytes: int | None = None
    checksum: str | None = None
    manifest_json: dict[str, Any] | None = None


async def list_for_asset(
    session: AsyncSession, asset_id: uuid.UUID
) -> list[AssetModelEffect]:
    """按创建时间倒序读取一个模型素材的全部特效。

    Args: session, asset_id。
    """
    stmt = (
        select(AssetModelEffect)
        .where(AssetModelEffect.asset_id == asset_id)
        .order_by(
            AssetModelEffect.created_at.desc(),
            AssetModelEffect.id.desc(),
        )
    )
    return list((await session.scalars(stmt)).all())


async def get_for_asset(
    session: AsyncSession,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
    *,
    should_lock: bool = False,
) -> AssetModelEffect | None:
    """按模型 id 与特效 id 读取单行；跨素材访问返回 None。

    Args: session, asset_id, effect_id, should_lock。
    """
    stmt = select(AssetModelEffect).where(
        AssetModelEffect.asset_id == asset_id,
        AssetModelEffect.id == effect_id,
    )
    if should_lock:
        stmt = stmt.with_for_update()
    return await session.scalar(stmt)


async def insert(
    session: AsyncSession, data: ModelEffectWrite
) -> AssetModelEffect:
    """写入一行模型特效并 flush 取回数据库默认时间戳。

    Args: session, data。
    """
    row = AssetModelEffect(
        id=data.effect_id,
        asset_id=data.asset_id,
        name=data.name,
        description=data.description,
        schema_version=data.schema_version,
        content_type="application/json",
        size_bytes=data.size_bytes,
        checksum=data.checksum,
        manifest_json=data.manifest_json,
        created_by=data.created_by,
    )
    session.add(row)
    await session.flush()
    await session.refresh(row)
    return row


async def apply_patch(
    session: AsyncSession, row: AssetModelEffect, patch: ModelEffectPatch
) -> AssetModelEffect:
    """就地更新模型特效行并 flush。

    Args: session, row, patch。
    """
    if patch.name is not None:
        row.name = patch.name
    if patch.description is not None:
        row.description = patch.description
    if patch.schema_version is not None:
        row.schema_version = patch.schema_version
    if patch.size_bytes is not None:
        row.size_bytes = patch.size_bytes
    if patch.checksum is not None:
        row.checksum = patch.checksum
    if patch.manifest_json is not None:
        row.manifest_json = patch.manifest_json
    await session.flush()
    await session.refresh(row)
    return row


async def remove(
    session: AsyncSession, asset_id: uuid.UUID, effect_id: uuid.UUID
) -> None:
    """删除一条模型特效行。

    Args: session, asset_id, effect_id。
    """
    await session.execute(
        delete(AssetModelEffect).where(
            AssetModelEffect.asset_id == asset_id,
            AssetModelEffect.id == effect_id,
        )
    )


async def count_for_asset(session: AsyncSession, asset_id: uuid.UUID) -> int:
    """统计单个模型素材关联的特效数量。

    Args: session, asset_id。
    """
    stmt = select(func.count(AssetModelEffect.id)).where(
        AssetModelEffect.asset_id == asset_id
    )
    return int((await session.scalar(stmt)) or 0)


async def count_for_assets(
    session: AsyncSession, asset_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """按模型素材 id 批量统计关联的特效数量，避免列表接口 N+1 查询。

    Args: session, asset_ids。
    """
    if not asset_ids:
        return {}
    stmt = (
        select(AssetModelEffect.asset_id, func.count(AssetModelEffect.id))
        .where(AssetModelEffect.asset_id.in_(list(asset_ids)))
        .group_by(AssetModelEffect.asset_id)
    )
    rows = (await session.execute(stmt)).all()
    return {asset_id: int(total) for asset_id, total in rows}


async def remove_for_asset(session: AsyncSession, asset_id: uuid.UUID) -> None:
    """删除模型素材下全部特效行。

    Args: session, asset_id。
    """
    await session.execute(
        delete(AssetModelEffect).where(AssetModelEffect.asset_id == asset_id)
    )
