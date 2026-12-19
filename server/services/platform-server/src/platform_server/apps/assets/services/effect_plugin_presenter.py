"""特效插件与版本 ORM 行到对外 Pydantic 出参模型的转换器。"""

import uuid
from typing import cast

from platform_server.apps.assets import keys
from platform_server.apps.assets.models.effect_plugin import (
    EffectPlugin,
    EffectPluginVersion,
)
from platform_server.apps.assets.schemas.effect_plugin import (
    EffectPluginFileOut,
    EffectPluginOut,
    EffectPluginVersionOut,
)


def aggregate_plugin_status(versions: list[EffectPluginVersion]) -> str:
    """按确定优先级聚合插件主表状态：published > deprecated > draft > disabled。

    Args: versions。
    """
    statuses = {item.status for item in versions}
    for status in ("published", "deprecated", "draft"):
        if status in statuses:
            return status
    return "disabled"


def _pick_primary_version(
    versions: list[EffectPluginVersion],
    status: str,
    preferred_version: str | None = None,
) -> EffectPluginVersion:
    candidates = [item for item in versions if item.status == status]
    if not candidates:
        candidates = versions
    if preferred_version is not None:
        for item in candidates:
            if item.version == preferred_version:
                return item
    return candidates[0]


def _has_custom_cover(plugin: EffectPlugin) -> bool:
    cover_prefix = f"{keys.effect_plugin_prefix(plugin.id)}cover."
    return plugin.thumbnail_path.startswith(cover_prefix)


def sync_plugin_summary(
    plugin: EffectPlugin,
    versions: list[EffectPluginVersion],
    *,
    preferred_version: str | None = None,
) -> None:
    """依据现存版本重算插件主表状态、主版本、运行时、展示元信息与有效封面路径。

    Args: plugin, versions, preferred_version。
    """
    if not versions:
        return
    status = aggregate_plugin_status(versions)
    primary = _pick_primary_version(versions, status, preferred_version)
    plugin.status = status
    plugin.latest_version = primary.version
    plugin.runtime = primary.runtime
    manifest = primary.manifest_json or {}
    name = manifest.get("name")
    if isinstance(name, str) and name:
        plugin.name = name
    description = manifest.get("description")
    if isinstance(description, str):
        plugin.description = description
    category = manifest.get("category")
    if isinstance(category, str) and category:
        plugin.category = category
    raw_tags = manifest.get("tags")
    if isinstance(raw_tags, list):
        plugin.tags_json = [str(tag) for tag in cast(list[object], raw_tags)]
    if not _has_custom_cover(plugin):
        raw_thumb = manifest.get("thumbnail")
        plugin.thumbnail_path = raw_thumb if isinstance(raw_thumb, str) else ""


def with_slash(base: str) -> str:
    """确保公开前缀以 `/` 结尾。Args: base。"""
    return base if base.endswith("/") else f"{base}/"


def public_base_url(public_base: str, version: EffectPluginVersion) -> str:
    """拼出已发布插件版本的公开对象存储前缀；草稿或内置返回空串。"""
    if version.status not in ("published", "deprecated"):
        return ""
    if version.entry_file.startswith("builtin:"):
        return ""
    prefix = keys.effect_plugin_public_prefix(
        version.plugin_id, version.version
    )
    return f"{with_slash(public_base)}{prefix}"


def present_version(
    version: EffectPluginVersion,
    *,
    public_base: str,
    ref_count: int,
) -> EffectPluginVersionOut:
    """将单个插件版本 ORM 行转为对外出参。"""
    files = [
        EffectPluginFileOut.model_validate(item)
        for item in (version.files_json or [])
    ]
    return EffectPluginVersionOut(
        id=version.id,
        plugin_id=version.plugin_id,
        version=version.version,
        api_version=version.api_version,
        runtime=version.runtime,
        status=version.status,
        entry_file=version.entry_file,
        package_size_bytes=version.package_size_bytes,
        checksum=version.checksum,
        manifest=dict(version.manifest_json or {}),
        files=files,
        release_notes=version.release_notes,
        public_base_url=public_base_url(public_base, version),
        reference_count=ref_count,
        published_at=version.published_at,
        created_at=version.created_at,
        updated_at=version.updated_at,
        created_by=version.created_by,
    )


def _thumbnail_url(
    plugin: EffectPlugin,
    latest: EffectPluginVersion | None,
    public_base: str,
) -> str:
    clean = plugin.thumbnail_path.lstrip("/")
    if not clean:
        return ""
    if clean.startswith("effect-plugins/"):
        return f"{with_slash(public_base)}{clean}"
    if latest is None:
        return ""
    base = public_base_url(public_base, latest)
    if base:
        return f"{base}{clean}"
    return (
        f"/api/v1/platform/effect-plugins/{plugin.id}"
        f"/versions/{latest.version}/files/{clean}"
    )


def _pick_latest(
    plugin: EffectPlugin, versions: list[EffectPluginVersion]
) -> EffectPluginVersion | None:
    for item in versions:
        if item.version == plugin.latest_version:
            return item
    return versions[0] if versions else None


def present_plugin(
    plugin: EffectPlugin,
    versions: list[EffectPluginVersion],
    ref_counts: dict[uuid.UUID, int],
    *,
    public_base: str,
) -> EffectPluginOut:
    """将插件主表行与版本列表汇总为对外列表项。"""
    latest = _pick_latest(plugin, versions)
    total_refs = sum(ref_counts.get(ver.id, 0) for ver in versions)
    return EffectPluginOut(
        id=plugin.id,
        slug=plugin.slug,
        name=plugin.name,
        description=plugin.description,
        category=plugin.category,
        source=plugin.source,
        runtime=plugin.runtime,
        status=plugin.status,
        latest_version=plugin.latest_version,
        tags=list(plugin.tags_json or []),
        thumbnail_url=_thumbnail_url(plugin, latest, public_base),
        reference_count=total_refs,
        latest_manifest=dict(latest.manifest_json or {}) if latest else {},
        created_at=plugin.created_at,
        updated_at=plugin.updated_at,
        created_by=plugin.created_by,
    )
