"""提供模型压缩档记录的查询与写入数据访问（不提交事务）。"""

import uuid
from dataclasses import dataclass

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.ids import uuid7
from platform_server.apps.assets.models import AssetModelVariant


@dataclass(frozen=True)
class VariantResult:
    """压缩档产物的文件大小与校验和。"""

    size_bytes: int
    checksum: str


async def seed_pending(
    session: AsyncSession, asset_id: uuid.UUID, names: tuple[str, ...]
) -> None:
    """为素材初始化待处理压缩档记录，已存在的记录保持不变。

    Args: session, asset_id, names。
    """
    if not names:
        return
    await session.execute(
        insert(AssetModelVariant)
        .values(
            [
                {
                    "id": uuid7(),
                    "asset_id": asset_id,
                    "variant": name,
                    "status": "pending",
                }
                for name in names
            ]
        )
        .on_conflict_do_nothing(
            index_elements=[
                AssetModelVariant.asset_id,
                AssetModelVariant.variant,
            ]
        )
    )


async def reset_for_retry(
    session: AsyncSession, asset_id: uuid.UUID, names: tuple[str, ...]
) -> None:
    """将指定压缩档重置为待处理状态并清空失败信息。

    Args: session, asset_id, names。
    """
    await session.execute(
        update(AssetModelVariant)
        .where(
            AssetModelVariant.asset_id == asset_id,
            AssetModelVariant.variant.in_(names),
        )
        .values(status="pending", error="", size_bytes=None, checksum=None)
    )


async def mark_ready(
    session: AsyncSession,
    asset_id: uuid.UUID,
    variant: str,
    result: VariantResult,
) -> None:
    """将指定压缩档标记为就绪并记录产物元信息。

    Args: session, asset_id, variant, result。
    """
    await session.execute(
        update(AssetModelVariant)
        .where(
            AssetModelVariant.asset_id == asset_id,
            AssetModelVariant.variant == variant,
        )
        .values(
            status="ready",
            size_bytes=result.size_bytes,
            checksum=result.checksum,
            error="",
        )
    )


async def mark_failed(
    session: AsyncSession, asset_id: uuid.UUID, variant: str, reason: str
) -> None:
    """将指定压缩档标记为失败并记录原因。

    Args: session, asset_id, variant, reason。
    """
    await session.execute(
        update(AssetModelVariant)
        .where(
            AssetModelVariant.asset_id == asset_id,
            AssetModelVariant.variant == variant,
        )
        .values(status="failed", error=reason)
    )


async def list_for_asset(
    session: AsyncSession, asset_id: uuid.UUID
) -> list[AssetModelVariant]:
    """查询单个素材下的全部压缩档记录。

    Args: session, asset_id。
    """
    rows = await session.execute(
        select(AssetModelVariant).where(AssetModelVariant.asset_id == asset_id)
    )
    return list(rows.scalars().all())


async def list_for_assets(
    session: AsyncSession, asset_ids: list[uuid.UUID]
) -> list[AssetModelVariant]:
    """批量查询多个素材下的全部压缩档记录。

    Args: session, asset_ids。
    """
    if not asset_ids:
        return []
    rows = await session.execute(
        select(AssetModelVariant).where(
            AssetModelVariant.asset_id.in_(asset_ids)
        )
    )
    return list(rows.scalars().all())


async def remove_for_asset(session: AsyncSession, asset_id: uuid.UUID) -> None:
    """删除指定素材下的全部压缩档记录。

    Args: session, asset_id。
    """
    await session.execute(
        delete(AssetModelVariant).where(AssetModelVariant.asset_id == asset_id)
    )
