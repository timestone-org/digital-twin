"""提供素材记录的查询与写入数据访问（不提交事务）。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStat
from platform_server.apps.assets.models import Asset, AssetModelVariant


@dataclass(frozen=True)
class AssetWrite:
    """待写入的素材记录字段集合。"""

    asset_id: uuid.UUID
    kind: str
    name: str
    content_type: str
    size_bytes: int
    checksum: str
    created_by: str


async def insert_if_absent(session: AsyncSession, write: AssetWrite) -> None:
    """写入素材记录，若主键已存在则忽略。

    Args: session, write。
    """
    await session.execute(
        insert(Asset)
        .values(
            id=write.asset_id,
            kind=write.kind,
            name=write.name,
            content_type=write.content_type,
            size_bytes=write.size_bytes,
            checksum=write.checksum,
            created_by=write.created_by,
        )
        .on_conflict_do_nothing(index_elements=[Asset.id])
    )


async def get(session: AsyncSession, asset_id: uuid.UUID) -> Asset | None:
    """按素材 ID 获取单条记录，不存在时返回 None。

    Args: session, asset_id。
    """
    return await session.get(Asset, asset_id)


async def registered_assets(
    session: AsyncSession, asset_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, Asset]:
    """按一组素材 ID 读取已登记记录。Args: session, asset_ids。"""
    rows = await session.scalars(select(Asset).where(Asset.id.in_(asset_ids)))
    return {row.id: row for row in rows}


# LIKE 查询通配符与转义字符映射
_LIKE_SPECIALS = str.maketrans({"\\": r"\\", "%": r"\%", "_": r"\_"})


def name_contains(text: str) -> str:
    """将关键词转换为安全的 LIKE 包含匹配模式。

    Args: text。
    """
    return f"%{text.translate(_LIKE_SPECIALS)}%"


async def list_by_kind(
    session: AsyncSession,
    *,
    kind: str | None,
    keyword: str | None,
    limit: int,
    offset: int,
) -> list[Asset]:
    """按类型与名称关键词分页列出素材，按创建时间倒序。

    Args: session, kind, keyword, limit, offset。
    """
    statement = select(Asset)
    if kind is not None:
        statement = statement.where(Asset.kind == kind)
    if keyword is not None:
        statement = statement.where(
            Asset.name.ilike(name_contains(keyword), escape="\\")
        )
    rows = await session.execute(
        statement.order_by(Asset.created_at.desc(), Asset.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return list(rows.scalars().all())


async def remove(session: AsyncSession, asset_id: uuid.UUID) -> None:
    """按 ID 删除素材记录，记录不存在时不报错。

    Args: session, asset_id。
    """
    await session.execute(delete(Asset).where(Asset.id == asset_id))


async def rename(session: AsyncSession, asset_id: uuid.UUID, name: str) -> None:
    """更新指定素材的显示名称。

    Args: session, asset_id, name。
    """
    await session.execute(
        update(Asset).where(Asset.id == asset_id).values(name=name)
    )


@dataclass(frozen=True)
class ContentWrite:
    """待切换的素材内容版本与上传凭证信息。"""

    upload_id: uuid.UUID
    revision: uuid.UUID
    stat: ObjectStat


async def switch_content(
    session: AsyncSession,
    asset_id: uuid.UUID,
    expected: str,
    write: ContentWrite,
) -> bool:
    """按预期校验和原子切换素材内容版本。

    Args: session, asset_id, expected, write。
    """
    result = await session.execute(
        update(Asset)
        .where(Asset.id == asset_id, Asset.checksum == expected)
        .values(
            content_revision=write.revision,
            content_upload_id=write.upload_id,
            content_type=write.stat.content_type,
            size_bytes=write.stat.size_bytes,
            checksum=write.stat.etag,
        )
        .returning(Asset.id)
    )
    return result.scalar_one_or_none() is not None


async def lock_revision(
    session: AsyncSession,
    asset_id: uuid.UUID,
    revision: uuid.UUID | None,
) -> bool:
    """锁定与指定版本匹配的素材记录。

    Args: session, asset_id, revision。
    """
    result = await session.execute(
        select(Asset.id)
        .where(Asset.id == asset_id, Asset.content_revision == revision)
        .with_for_update()
    )
    return result.scalar_one_or_none() is not None


async def model_content(
    session: AsyncSession,
    asset_id: uuid.UUID,
    variant: str,
) -> tuple[uuid.UUID | None, bool] | None:
    """查询模型素材的当前内容版本与指定压缩档是否就绪。

    Args: session, asset_id, variant。
    """
    result = await session.execute(
        select(Asset.content_revision, AssetModelVariant.status)
        .outerjoin(
            AssetModelVariant,
            (AssetModelVariant.asset_id == Asset.id)
            & (AssetModelVariant.variant == variant),
        )
        .where(Asset.id == asset_id, Asset.kind == "model")
    )
    row = result.tuples().one_or_none()
    if row is None:
        return None
    revision, status = row
    return revision, status == "ready"
