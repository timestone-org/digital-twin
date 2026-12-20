"""提供内置标准三维特效插件清单读取与幂等初始化能力。"""

import hashlib
import json
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.assets.crud import effect_plugin as plugin_crud
from platform_server.apps.assets.schemas.effect_plugin import (
    EffectPluginManifestIn,
)

# 内置插件确定性 UUID 命名空间
_BUILTIN_NAMESPACE = uuid.UUID("a9f70c1b-7c4e-5d9a-9e8a-47a8b12c3401")
# 内置插件清单文件路径
_CATALOG_PATH = Path(__file__).resolve().parents[1] / (
    "builtin_effect_plugins.json"
)


def builtin_plugin_id(slug: str) -> uuid.UUID:
    """按 slug 派生确定性内置插件 UUIDv5。Args: slug。"""
    return uuid.uuid5(_BUILTIN_NAMESPACE, f"effect-plugin:{slug}")


def builtin_version_id(slug: str, version: str) -> uuid.UUID:
    """按 slug 与 version 派生确定性内置版本 UUIDv5。Args: slug, version。"""
    return uuid.uuid5(_BUILTIN_NAMESPACE, f"effect-plugin:{slug}@{version}")


def load_builtin_effect_plugin_manifests() -> tuple[dict[str, Any], ...]:
    """读取随包交付的内置标准特效插件清单。"""
    raw = json.loads(_CATALOG_PATH.read_text(encoding="utf-8"))
    if not isinstance(raw, list):
        raise ValueError("内置特效插件清单必须是 JSON 数组")
    return tuple(
        cast(dict[str, Any], entry)
        for entry in cast(list[object], raw)
        if isinstance(entry, dict)
    )


async def _upsert_builtin_plugin(
    session: AsyncSession, manifest: EffectPluginManifestIn
) -> tuple[uuid.UUID, bool]:
    """创建或更新内置插件主记录并返回插件标识与新增标记。

    Args: session, manifest。
    """
    existing = await plugin_crud.get_plugin_by_slug(session, manifest.slug)
    if existing is None:
        plugin_id = builtin_plugin_id(manifest.slug)
        await plugin_crud.insert_plugin(
            session,
            plugin_crud.PluginCreateData(
                plugin_id=plugin_id,
                slug=manifest.slug,
                name=manifest.name,
                description=manifest.description,
                category=manifest.category,
                source="builtin",
                runtime=manifest.runtime,
                status="published",
                latest_version=manifest.version,
                tags_json=list(manifest.tags),
                thumbnail_path=manifest.thumbnail,
                created_by="system",
            ),
        )
        return plugin_id, True
    existing.name = manifest.name
    existing.description = manifest.description
    existing.category = manifest.category
    existing.latest_version = manifest.version
    existing.tags_json = list(manifest.tags)
    existing.status = "published"
    if manifest.thumbnail and not existing.thumbnail_path.startswith(
        "effect-plugins/"
    ):
        existing.thumbnail_path = manifest.thumbnail
    return existing.id, False


async def _upsert_builtin_version(
    session: AsyncSession,
    plugin_id: uuid.UUID,
    manifest: EffectPluginManifestIn,
    normalized: dict[str, Any],
) -> None:
    """创建或更新内置插件的版本记录。

    Args: session, plugin_id, manifest, normalized。
    """
    checksum = hashlib.sha256(
        json.dumps(normalized, sort_keys=True, ensure_ascii=False).encode(
            "utf-8"
        )
    ).hexdigest()
    existing_ver = await plugin_crud.get_version(
        session, plugin_id, manifest.version
    )
    if existing_ver is None:
        await plugin_crud.insert_version(
            session,
            plugin_crud.PluginVersionWriteData(
                version_id=builtin_version_id(manifest.slug, manifest.version),
                plugin_id=plugin_id,
                version=manifest.version,
                api_version=manifest.api_version,
                runtime=manifest.runtime,
                status="published",
                entry_file=manifest.entry,
                package_size_bytes=0,
                checksum=checksum,
                manifest_json=normalized,
                files_json=[],
                release_notes="系统内置标准三维特效插件",
                published_at=datetime.now(UTC),
                created_by="system",
            ),
        )
        return
    existing_ver.manifest_json = normalized
    existing_ver.checksum = checksum
    existing_ver.status = "published"


async def seed_builtin_effect_plugins(session: AsyncSession) -> int:
    """幂等初始化内置标准三维特效插件并返回新增数量。Args: session。"""
    added = 0
    for raw in load_builtin_effect_plugin_manifests():
        manifest = EffectPluginManifestIn.model_validate(raw)
        normalized = manifest.model_dump(
            mode="json", by_alias=True, exclude_none=True
        )
        plugin_id, created = await _upsert_builtin_plugin(session, manifest)
        if created:
            added += 1
        await _upsert_builtin_version(session, plugin_id, manifest, normalized)
    await session.flush()
    return added
