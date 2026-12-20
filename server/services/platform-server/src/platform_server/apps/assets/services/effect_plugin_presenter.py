"""提供特效插件与版本记录到对外响应模型的转换能力。"""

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
    """根据版本集合聚合插件主状态。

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
    """选择插件的展示主版本。

    Args: versions, status, preferred_version。
    """
    candidates = [item for item in versions if item.status == status]
    if not candidates:
        candidates = versions
    if preferred_version is not None:
        for item in candidates:
            if item.version == preferred_version:
                return item
    return candidates[0]


def _has_custom_cover(plugin: EffectPlugin) -> bool:
    """判断插件是否已配置自定义封面。

    Args: plugin。
    """
    cover_prefix = f"{keys.effect_plugin_prefix(plugin.id)}cover."
    return plugin.thumbnail_path.startswith(cover_prefix)


def sync_plugin_summary(
    plugin: EffectPlugin,
    versions: list[EffectPluginVersion],
    *,
    preferred_version: str | None = None,
) -> None:
    """依据现存版本同步插件主表摘要信息。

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
    """生成已发布外部插件版本的公开前缀，不可公开时返回空串。

    Args: public_base, version。
    """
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
    """将插件版本记录转换为对外响应模型。

    Args: version, public_base, ref_count。
    """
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
    """计算插件封面访问地址。

    Args: plugin, latest, public_base。
    """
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
    """选择插件对应的最新版本记录。

    Args: plugin, versions。
    """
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
    """将插件及其版本信息汇总为对外列表项模型。

    Args: plugin, versions, ref_counts, public_base。
    """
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
