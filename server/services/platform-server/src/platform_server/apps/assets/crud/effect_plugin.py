"""提供特效插件、版本及引用关联表的数据访问。"""

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import LIKE_ESCAPE, escape_like, ilike_ci
from platform_server.apps.assets.models.asset import Asset
from platform_server.apps.assets.models.asset_effect import AssetModelEffect
from platform_server.apps.assets.models.effect_plugin import (
    AssetModelEffectPlugin,
    EffectPlugin,
    EffectPluginVersion,
)


@dataclass(frozen=True)
class PluginQuery:
    """分页检索插件目录的过滤条件。"""

    keyword: str | None = None
    category: str | None = None
    runtime: str | None = None
    source: str | None = None
    status: str | None = None
    page: int = 1
    size: int = 20


@dataclass(frozen=True)
class PluginCreateData:
    """新建插件主表行的载荷。"""

    plugin_id: uuid.UUID
    slug: str
    name: str
    description: str
    category: str
    source: str
    runtime: str
    status: str
    latest_version: str
    tags_json: list[str]
    thumbnail_path: str
    created_by: str


@dataclass(frozen=True)
class PluginVersionWriteData:
    """新建插件版本行的载荷。"""

    version_id: uuid.UUID
    plugin_id: uuid.UUID
    version: str
    api_version: int
    runtime: str
    status: str
    entry_file: str
    package_size_bytes: int
    checksum: str
    manifest_json: dict[str, Any]
    files_json: list[dict[str, Any]]
    release_notes: str
    published_at: datetime | None
    created_by: str


@dataclass(frozen=True)
class PluginReferenceRow:
    """引用某插件版本的模型特效摘要。"""

    asset_id: uuid.UUID
    asset_name: str
    effect_id: uuid.UUID
    effect_name: str


def _apply_filters(stmt: Any, query: PluginQuery) -> Any:
    """向插件查询语句追加过滤条件。Args: stmt, query。"""
    if query.category:
        stmt = stmt.where(EffectPlugin.category == query.category)
    if query.runtime:
        stmt = stmt.where(EffectPlugin.runtime == query.runtime)
    if query.source:
        stmt = stmt.where(EffectPlugin.source == query.source)
    if query.status:
        stmt = stmt.where(EffectPlugin.status == query.status)
    if query.keyword:
        pattern = f"%{escape_like(query.keyword)}%"
        stmt = stmt.where(
            or_(
                ilike_ci(EffectPlugin.name, pattern, escape=LIKE_ESCAPE),
                ilike_ci(EffectPlugin.slug, pattern, escape=LIKE_ESCAPE),
                ilike_ci(EffectPlugin.description, pattern, escape=LIKE_ESCAPE),
            )
        )
    return stmt


async def list_plugins(
    session: AsyncSession, query: PluginQuery
) -> tuple[list[EffectPlugin], int]:
    """按过滤条件分页列特效插件。Args: session, query。"""
    count_stmt = _apply_filters(
        select(func.count()).select_from(EffectPlugin), query
    )
    total = int((await session.scalar(count_stmt)) or 0)
    offset = (query.page - 1) * query.size
    stmt = _apply_filters(select(EffectPlugin), query).order_by(
        EffectPlugin.source.asc(),
        EffectPlugin.updated_at.desc(),
        EffectPlugin.id.desc(),
    )
    rows = list(
        (await session.scalars(stmt.offset(offset).limit(query.size))).all()
    )
    return rows, total


async def get_plugin(
    session: AsyncSession, plugin_id: uuid.UUID
) -> EffectPlugin | None:
    """按主键读取单个插件。Args: session, plugin_id。"""
    return await session.get(EffectPlugin, plugin_id)


async def get_plugin_by_slug(
    session: AsyncSession, slug: str
) -> EffectPlugin | None:
    """按全局唯一 slug 读取单个插件。Args: session, slug。"""
    stmt = select(EffectPlugin).where(EffectPlugin.slug == slug)
    return await session.scalar(stmt)


async def list_versions(
    session: AsyncSession, plugin_id: uuid.UUID
) -> list[EffectPluginVersion]:
    """按创建时间倒序列出一个插件的全部版本。Args: session, plugin_id。"""
    stmt = (
        select(EffectPluginVersion)
        .where(EffectPluginVersion.plugin_id == plugin_id)
        .order_by(
            EffectPluginVersion.created_at.desc(),
            EffectPluginVersion.id.desc(),
        )
    )
    return list((await session.scalars(stmt)).all())


async def list_versions_for_plugins(
    session: AsyncSession, plugin_ids: list[uuid.UUID]
) -> list[EffectPluginVersion]:
    """批量读取多个插件的全部版本。Args: session, plugin_ids。"""
    if not plugin_ids:
        return []
    stmt = (
        select(EffectPluginVersion)
        .where(EffectPluginVersion.plugin_id.in_(plugin_ids))
        .order_by(EffectPluginVersion.created_at.desc())
    )
    return list((await session.scalars(stmt)).all())


async def get_version(
    session: AsyncSession, plugin_id: uuid.UUID, version: str
) -> EffectPluginVersion | None:
    """按插件 id 与版本号读取单个版本。Args: session, plugin_id, version。"""
    stmt = select(EffectPluginVersion).where(
        EffectPluginVersion.plugin_id == plugin_id,
        EffectPluginVersion.version == version,
    )
    return await session.scalar(stmt)


async def resolve_versions_by_pairs(
    session: AsyncSession, pairs: list[tuple[str, str]]
) -> dict[tuple[str, str], tuple[EffectPlugin, EffectPluginVersion]]:
    """按 (slug, version) 批量解析插件与版本记录。Args: session, pairs。"""
    if not pairs:
        return {}
    slugs = sorted({slug for slug, _ in pairs})
    stmt = (
        select(EffectPlugin, EffectPluginVersion)
        .join(
            EffectPluginVersion,
            EffectPluginVersion.plugin_id == EffectPlugin.id,
        )
        .where(EffectPlugin.slug.in_(slugs))
    )
    rows = (await session.execute(stmt)).all()
    wanted = set(pairs)
    return {
        (plugin.slug, ver.version): (plugin, ver)
        for plugin, ver in rows
        if (plugin.slug, ver.version) in wanted
    }


async def insert_plugin(
    session: AsyncSession, data: PluginCreateData
) -> EffectPlugin:
    """新增插件记录并返回刷新后的对象。Args: session, data。"""
    row = EffectPlugin(
        id=data.plugin_id,
        slug=data.slug,
        name=data.name,
        description=data.description,
        category=data.category,
        source=data.source,
        runtime=data.runtime,
        status=data.status,
        latest_version=data.latest_version,
        tags_json=data.tags_json,
        thumbnail_path=data.thumbnail_path,
        created_by=data.created_by,
    )
    session.add(row)
    await session.flush()
    await session.refresh(row)
    return row


async def insert_version(
    session: AsyncSession, data: PluginVersionWriteData
) -> EffectPluginVersion:
    """新增插件版本记录并返回刷新后的对象。Args: session, data。"""
    row = EffectPluginVersion(
        id=data.version_id,
        plugin_id=data.plugin_id,
        version=data.version,
        api_version=data.api_version,
        runtime=data.runtime,
        status=data.status,
        entry_file=data.entry_file,
        package_size_bytes=data.package_size_bytes,
        checksum=data.checksum,
        manifest_json=data.manifest_json,
        files_json=data.files_json,
        release_notes=data.release_notes,
        published_at=data.published_at,
        created_by=data.created_by,
    )
    session.add(row)
    await session.flush()
    await session.refresh(row)
    return row


async def count_references_by_versions(
    session: AsyncSession, version_ids: list[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """批量统计每个插件版本被引用的特效数量。Args: session, version_ids。"""
    if not version_ids:
        return {}
    stmt = (
        select(
            AssetModelEffectPlugin.plugin_version_id,
            func.count(AssetModelEffectPlugin.effect_id),
        )
        .where(AssetModelEffectPlugin.plugin_version_id.in_(version_ids))
        .group_by(AssetModelEffectPlugin.plugin_version_id)
    )
    rows = (await session.execute(stmt)).all()
    return {row[0]: int(row[1]) for row in rows}


async def list_version_references(
    session: AsyncSession, version_id: uuid.UUID
) -> list[PluginReferenceRow]:
    """查询引用某插件版本的全部模型与特效方案。Args: session, version_id。"""
    stmt = (
        select(
            Asset.id,
            Asset.name,
            AssetModelEffect.id,
            AssetModelEffect.name,
        )
        .select_from(AssetModelEffectPlugin)
        .join(
            AssetModelEffect,
            AssetModelEffect.id == AssetModelEffectPlugin.effect_id,
        )
        .join(Asset, Asset.id == AssetModelEffect.asset_id)
        .where(AssetModelEffectPlugin.plugin_version_id == version_id)
        .order_by(Asset.name.asc(), AssetModelEffect.name.asc())
    )
    rows = (await session.execute(stmt)).all()
    return [
        PluginReferenceRow(
            asset_id=r[0], asset_name=r[1], effect_id=r[2], effect_name=r[3]
        )
        for r in rows
    ]


async def list_plugin_references(
    session: AsyncSession, plugin_id: uuid.UUID
) -> list[PluginReferenceRow]:
    """查询引用某插件任意版本的全部模型与特效方案。Args: session, plugin_id。"""
    stmt = (
        select(
            Asset.id,
            Asset.name,
            AssetModelEffect.id,
            AssetModelEffect.name,
        )
        .select_from(AssetModelEffectPlugin)
        .join(
            EffectPluginVersion,
            EffectPluginVersion.id == AssetModelEffectPlugin.plugin_version_id,
        )
        .join(
            AssetModelEffect,
            AssetModelEffect.id == AssetModelEffectPlugin.effect_id,
        )
        .join(Asset, Asset.id == AssetModelEffect.asset_id)
        .where(EffectPluginVersion.plugin_id == plugin_id)
        .distinct()
        .order_by(Asset.name.asc(), AssetModelEffect.name.asc())
    )
    rows = (await session.execute(stmt)).all()
    return [
        PluginReferenceRow(
            asset_id=r[0], asset_name=r[1], effect_id=r[2], effect_name=r[3]
        )
        for r in rows
    ]


async def list_effect_plugin_version_ids(
    session: AsyncSession, effect_id: uuid.UUID
) -> list[uuid.UUID]:
    """读取某模型特效方案关联的插件版本 id。Args: session, effect_id。"""
    stmt = select(AssetModelEffectPlugin.plugin_version_id).where(
        AssetModelEffectPlugin.effect_id == effect_id
    )
    return list((await session.scalars(stmt)).all())


async def replace_effect_plugin_refs(
    session: AsyncSession,
    effect_id: uuid.UUID,
    version_ids: list[uuid.UUID],
) -> None:
    """替换指定模型特效方案关联的插件版本引用。

    Args: session, effect_id, version_ids。
    """
    await session.execute(
        delete(AssetModelEffectPlugin).where(
            AssetModelEffectPlugin.effect_id == effect_id
        )
    )
    for version_id in dict.fromkeys(version_ids):
        session.add(
            AssetModelEffectPlugin(
                effect_id=effect_id, plugin_version_id=version_id
            )
        )
    await session.flush()


async def remove_version(session: AsyncSession, version_id: uuid.UUID) -> None:
    """删除单个插件版本记录。Args: session, version_id。"""
    await session.execute(
        delete(EffectPluginVersion).where(EffectPluginVersion.id == version_id)
    )
    await session.flush()


async def remove_plugin(session: AsyncSession, plugin_id: uuid.UUID) -> None:
    """删除插件主表记录。Args: session, plugin_id。"""
    await session.execute(
        delete(EffectPlugin).where(EffectPlugin.id == plugin_id)
    )
    await session.flush()
