"""提供三维特效插件导入、发布、状态管理与文件读取业务能力。"""

import asyncio
import base64
import binascii
import posixpath
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.objectstore import ObjectNotFound, ObjectStore, ObjectStoreError
from lib.utils.ids import uuid7
from platform_server.apps.assets import keys
from platform_server.apps.assets.crud import effect_plugin as plugin_crud
from platform_server.apps.assets.errors import (
    AssetStoreUnavailable,
    EffectPluginArchiveInvalid,
    EffectPluginBuiltinProtected,
    EffectPluginConflict,
    EffectPluginEsmDisabled,
    EffectPluginInUse,
    EffectPluginNotFound,
)
from platform_server.apps.assets.models.effect_plugin import (
    EffectPlugin,
    EffectPluginVersion,
)
from platform_server.apps.assets.schemas.effect_plugin import (
    EffectPluginDetailOut,
    EffectPluginImportOut,
    EffectPluginListOut,
    EffectPluginOut,
    EffectPluginRefOut,
    EffectPluginVersionOut,
)
from platform_server.apps.assets.services.effect_plugin_presenter import (
    present_plugin,
    present_version,
    sync_plugin_summary,
)
from platform_server.apps.assets.services.plugin_security import (
    ValidatedPluginBundle,
    has_valid_image_magic,
    validate_plugin_archive,
)
from platform_server.apps.assets.services.replacement import Sessions

_logger = get_logger("platform.assets.effect_plugins")
MAX_THUMBNAIL_BYTES = 700 * 1024  # 插件封面字节上限
# 封面 Data URL 正则
_THUMBNAIL_DATA_URL_RE = re.compile(
    r"^data:image/(png|webp);base64,([A-Za-z0-9+/=\s]+)$"
)


@dataclass(frozen=True)
class PluginRuntimeEnv:
    """插件服务所需的存储、事务与部署配置上下文。"""

    sessions: Sessions
    store: ObjectStore
    public_base: str
    esm_enabled: bool


@dataclass(frozen=True)
class PluginImportRequest:
    """导入插件包的业务参数。"""

    archive_bytes: bytes
    actor: str
    should_auto_publish: bool = False
    release_notes: str = ""


@dataclass(frozen=True)
class PluginStatusChange:
    """变更插件版本状态的业务参数。"""

    plugin_id: uuid.UUID
    version: str
    target_status: str
    actor: str


async def list_effect_plugins(
    session: AsyncSession,
    query: plugin_crud.PluginQuery,
    *,
    public_base: str,
    esm_enabled: bool,
) -> EffectPluginListOut:
    """分页列出特效插件目录。Args: session, query, public_base, esm_enabled。"""
    rows, total = await plugin_crud.list_plugins(session, query)
    versions = await plugin_crud.list_versions_for_plugins(
        session, [row.id for row in rows]
    )
    by_plugin: dict[uuid.UUID, list[EffectPluginVersion]] = {}
    for ver in versions:
        by_plugin.setdefault(ver.plugin_id, []).append(ver)
    ref_counts = await plugin_crud.count_references_by_versions(
        session, [ver.id for ver in versions]
    )
    items = [
        present_plugin(
            row,
            by_plugin.get(row.id, []),
            ref_counts,
            public_base=public_base,
        )
        for row in rows
    ]
    return EffectPluginListOut(
        items=items,
        page=query.page,
        size=query.size,
        total=total,
        esm_enabled=esm_enabled,
    )


async def get_effect_plugin(
    session: AsyncSession,
    plugin_id: uuid.UUID,
    *,
    public_base: str,
) -> EffectPluginDetailOut:
    """读取插件详情及版本。Args: session, plugin_id, public_base。"""
    plugin = await plugin_crud.get_plugin(session, plugin_id)
    if plugin is None:
        raise EffectPluginNotFound("找不到该特效插件")
    versions = await plugin_crud.list_versions(session, plugin.id)
    ref_counts = await plugin_crud.count_references_by_versions(
        session, [ver.id for ver in versions]
    )
    summary = present_plugin(
        plugin, versions, ref_counts, public_base=public_base
    )
    presented_versions = [
        present_version(
            ver,
            public_base=public_base,
            ref_count=ref_counts.get(ver.id, 0),
        )
        for ver in versions
    ]
    return EffectPluginDetailOut(
        **summary.model_dump(), versions=presented_versions
    )


async def list_effect_plugin_references(
    session: AsyncSession, plugin_id: uuid.UUID
) -> list[EffectPluginRefOut]:
    """查询引用指定特效插件的模型与方案摘要。Args: session, plugin_id。"""
    plugin = await plugin_crud.get_plugin(session, plugin_id)
    if plugin is None:
        raise EffectPluginNotFound("找不到该特效插件")
    rows = await plugin_crud.list_plugin_references(session, plugin_id)
    return [
        EffectPluginRefOut(
            asset_id=row.asset_id,
            asset_name=row.asset_name,
            effect_id=row.effect_id,
            effect_name=row.effect_name,
        )
        for row in rows
    ]


def _parse_thumbnail_data_url(data_url: str) -> tuple[str, str, bytes]:
    """解析并校验封面图 Data URL。Args: data_url。"""
    match = _THUMBNAIL_DATA_URL_RE.fullmatch(data_url.strip())
    if match is None:
        raise EffectPluginArchiveInvalid(
            "封面图必须是 PNG 或 WebP 格式的 Base64 Data URL"
        )
    ext = match.group(1)
    b64_payload = "".join(match.group(2).split())
    try:
        raw_bytes = base64.b64decode(b64_payload, validate=True)
    except (binascii.Error, ValueError) as error:
        raise EffectPluginArchiveInvalid("封面图 Base64 编码不合法") from error
    if not raw_bytes:
        raise EffectPluginArchiveInvalid("封面图内容不能为空")
    if len(raw_bytes) > MAX_THUMBNAIL_BYTES:
        raise EffectPluginArchiveInvalid("封面图大小不能超过 700 KiB")
    if not has_valid_image_magic(ext, raw_bytes):
        raise EffectPluginArchiveInvalid(
            "封面图文件头校验失败，仅支持合法 PNG 或 WebP 图片"
        )
    return ext, f"image/{ext}", raw_bytes


async def _cleanup_object(store: ObjectStore, key: str) -> None:
    """删除单个对象存储文件。Args: store, key。"""
    try:
        await store.delete(key)
    except ObjectStoreError:
        return


async def upload_effect_plugin_thumbnail(
    env: PluginRuntimeEnv,
    plugin_id: uuid.UUID,
    data_url: str,
    *,
    actor: str,
) -> EffectPluginOut:
    """校验并保存插件封面。Args: env, plugin_id, data_url, actor。"""
    ext, content_type, raw_bytes = _parse_thumbnail_data_url(data_url)
    async with env.sessions.session() as session:
        plugin = await plugin_crud.get_plugin(session, plugin_id)
        if plugin is None:
            raise EffectPluginNotFound("找不到该特效插件")
        old_thumbnail_path = plugin.thumbnail_path
    object_key = keys.effect_plugin_thumbnail_key(plugin_id, ext)
    try:
        await env.store.put_bytes(
            object_key, raw_bytes, content_type=content_type
        )
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("保存插件封面图失败") from error
    try:
        async with env.sessions.session() as session:
            plugin = await plugin_crud.get_plugin(session, plugin_id)
            if plugin is None:
                raise EffectPluginNotFound("找不到该特效插件")
            plugin.thumbnail_path = object_key
            await session.flush()
            versions = await plugin_crud.list_versions(session, plugin.id)
            ref_counts = await plugin_crud.count_references_by_versions(
                session, [ver.id for ver in versions]
            )
            out = present_plugin(
                plugin, versions, ref_counts, public_base=env.public_base
            )
    except Exception:
        if object_key != old_thumbnail_path:
            await _cleanup_object(env.store, object_key)
        raise
    cover_prefix = f"{keys.effect_plugin_prefix(plugin_id)}cover."
    if old_thumbnail_path.startswith(cover_prefix) and (
        old_thumbnail_path != object_key
    ):
        await _cleanup_object(env.store, old_thumbnail_path)
    _logger.info(
        "effect_plugin_thumbnail_updated",
        "特效插件封面图已更新",
        plugin_id=str(plugin_id),
        ext=ext,
        size_bytes=len(raw_bytes),
        actor=actor,
    )
    return out


async def _upload_bundle_files(
    store: ObjectStore,
    plugin_id: uuid.UUID,
    bundle: ValidatedPluginBundle,
    *,
    should_publish_public: bool,
) -> None:
    """上传包文件。Args: store, plugin_id, bundle, should_publish_public。"""
    version = bundle.manifest.version
    key_fn = (
        keys.effect_plugin_public_key
        if should_publish_public
        else keys.effect_plugin_staging_key
    )
    try:
        for item in bundle.files:
            await store.put_bytes(
                key_fn(plugin_id, version, item.path),
                item.payload,
                content_type=item.content_type,
            )
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材存储服务暂时不可用") from error


async def _cleanup_prefix(store: ObjectStore, prefix: str) -> None:
    """按前缀清理对象存储文件。Args: store, prefix。"""
    try:
        await store.delete_prefix(prefix)
    except ObjectStoreError:
        return


def _files_manifest(bundle: ValidatedPluginBundle) -> list[dict[str, Any]]:
    """生成插件包文件清单列表。Args: bundle。"""
    return [
        {
            "path": item.path,
            "size_bytes": len(item.payload),
            "content_type": item.content_type,
            "sha256": item.sha256,
        }
        for item in bundle.files
    ]


async def _reserve_import_slot(
    sessions: Sessions,
    bundle: ValidatedPluginBundle,
    request: PluginImportRequest,
) -> tuple[uuid.UUID, uuid.UUID, bool]:
    """预占插件与版本导入记录。Args: sessions, bundle, request。"""
    manifest = bundle.manifest
    try:
        async with sessions.session() as session:
            existing = await plugin_crud.get_plugin_by_slug(
                session, manifest.slug
            )
            if existing is not None:
                if existing.source == "builtin":
                    raise EffectPluginBuiltinProtected("内置标准插件不可覆盖")
                dup = await plugin_crud.get_version(
                    session, existing.id, manifest.version
                )
                if dup is not None:
                    raise EffectPluginConflict(
                        f"插件 {manifest.slug} 的版本 {manifest.version} 已存在"
                    )
                plugin_id = existing.id
                is_new_plugin = False
            else:
                plugin_id = uuid7()
                await plugin_crud.insert_plugin(
                    session,
                    plugin_crud.PluginCreateData(
                        plugin_id=plugin_id,
                        slug=manifest.slug,
                        name=manifest.name,
                        description=manifest.description,
                        category=manifest.category,
                        source="uploaded",
                        runtime=manifest.runtime,
                        status="draft",
                        latest_version=manifest.version,
                        tags_json=list(manifest.tags),
                        thumbnail_path=manifest.thumbnail,
                        created_by=request.actor,
                    ),
                )
                is_new_plugin = True
            version_id = uuid7()
            await plugin_crud.insert_version(
                session,
                plugin_crud.PluginVersionWriteData(
                    version_id=version_id,
                    plugin_id=plugin_id,
                    version=manifest.version,
                    api_version=manifest.api_version,
                    runtime=manifest.runtime,
                    status="draft",
                    entry_file=manifest.entry,
                    package_size_bytes=bundle.package_size_bytes,
                    checksum=bundle.checksum,
                    manifest_json=bundle.manifest_payload,
                    files_json=_files_manifest(bundle),
                    release_notes=request.release_notes.strip(),
                    published_at=None,
                    created_by=request.actor,
                ),
            )
    except IntegrityError as error:
        raise EffectPluginConflict(
            f"插件 {manifest.slug} 的版本 {manifest.version} 已存在"
        ) from error
    return plugin_id, version_id, is_new_plugin


async def _rollback_reserved_import(
    sessions: Sessions,
    plugin_id: uuid.UUID,
    version_id: uuid.UUID,
    *,
    is_new_plugin: bool,
) -> None:
    """清理导入占位。Args: sessions, plugin_id, version_id, is_new_plugin。"""
    try:
        async with sessions.session() as session:
            await plugin_crud.remove_version(session, version_id)
            if is_new_plugin:
                remaining = await plugin_crud.list_versions(session, plugin_id)
                if not remaining:
                    await plugin_crud.remove_plugin(session, plugin_id)
    except Exception as error:
        _logger.warning(
            "effect_plugin_import_rollback_failed",
            "导入上传失败后补偿清理草稿记录失败",
            plugin_id=str(plugin_id),
            version_id=str(version_id),
            reason=type(error).__name__,
        )


async def _finalize_imported_plugin(
    session: AsyncSession,
    plugin_id: uuid.UUID,
    bundle: ValidatedPluginBundle,
    request: PluginImportRequest,
    public_base: str,
    *,
    is_new_plugin: bool = False,
) -> tuple[EffectPluginOut, EffectPluginVersionOut]:
    """完成导入后的插件元数据更新。

    Args: session, plugin_id, bundle, request, public_base, is_new_plugin。
    """
    manifest = bundle.manifest
    plugin = await plugin_crud.get_plugin(session, plugin_id)
    ver = await plugin_crud.get_version(session, plugin_id, manifest.version)
    if plugin is None or ver is None:
        raise EffectPluginNotFound("找不到该插件版本")
    versions = await plugin_crud.list_versions(session, plugin.id)
    if request.should_auto_publish:
        ver.status = "published"
        ver.published_at = datetime.now(UTC)
    if request.should_auto_publish or not is_new_plugin or len(versions) != 1:
        sync_plugin_summary(plugin, versions, preferred_version=ver.version)
        await session.flush()
        await session.refresh(ver)
    return (
        present_plugin(plugin, versions, {}, public_base=public_base),
        present_version(ver, public_base=public_base, ref_count=0),
    )


async def import_effect_plugin(
    env: PluginRuntimeEnv, request: PluginImportRequest
) -> EffectPluginImportOut:
    """校验并导入一份 `.dtefx.zip` 插件包。Args: env, request。"""
    bundle = await asyncio.to_thread(
        validate_plugin_archive, request.archive_bytes
    )
    manifest = bundle.manifest
    if manifest.runtime == "esm" and not env.esm_enabled:
        raise EffectPluginEsmDisabled("当前部署已关闭 ESM 脚本型特效插件")
    plugin_id, version_id, is_new_plugin = await _reserve_import_slot(
        env.sessions, bundle, request
    )
    target_prefix = (
        keys.effect_plugin_public_prefix(plugin_id, manifest.version)
        if request.should_auto_publish
        else keys.effect_plugin_staging_prefix(plugin_id, manifest.version)
    )
    try:
        await _upload_bundle_files(
            env.store,
            plugin_id,
            bundle,
            should_publish_public=request.should_auto_publish,
        )
        async with env.sessions.session() as session:
            plugin_out, ver_out = await _finalize_imported_plugin(
                session,
                plugin_id,
                bundle,
                request,
                env.public_base,
                is_new_plugin=is_new_plugin,
            )
    except Exception:
        await _cleanup_prefix(env.store, target_prefix)
        await _rollback_reserved_import(
            env.sessions,
            plugin_id,
            version_id,
            is_new_plugin=is_new_plugin,
        )
        raise
    _logger.info(
        "effect_plugin_imported",
        "三维特效插件包已导入",
        plugin_id=str(plugin_id),
        slug=manifest.slug,
        version=manifest.version,
        runtime=manifest.runtime,
        status=ver_out.status,
        checksum=bundle.checksum,
        actor=request.actor,
    )
    return EffectPluginImportOut(
        plugin=plugin_out,
        version=ver_out,
        security_warnings=list(bundle.warnings),
    )


async def _copy_staging_to_public(
    store: ObjectStore,
    plugin_id: uuid.UUID,
    version: str,
    files: list[dict[str, Any]],
) -> None:
    """复制草稿文件至公开区。Args: store, plugin_id, version, files。"""
    try:
        for item in files:
            rel = str(item["path"])
            src = keys.effect_plugin_staging_key(plugin_id, version, rel)
            dst = keys.effect_plugin_public_key(plugin_id, version, rel)
            if await store.stat(dst) is None:
                await store.copy(src, dst)
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("发布插件文件到公开存储失败") from error


async def _complete_publish(
    session: AsyncSession,
    plugin: EffectPlugin,
    ver: EffectPluginVersion,
    *,
    public_base: str,
) -> EffectPluginVersionOut:
    """落库版本发布状态。Args: session, plugin, ver, public_base。"""
    versions = await plugin_crud.list_versions(session, plugin.id)
    ver.status = "published"
    ver.published_at = ver.published_at or datetime.now(UTC)
    sync_plugin_summary(plugin, versions, preferred_version=ver.version)
    await session.flush()
    await session.refresh(ver)
    refs = await plugin_crud.count_references_by_versions(session, [ver.id])
    return present_version(
        ver, public_base=public_base, ref_count=refs.get(ver.id, 0)
    )


async def _prepare_or_finish_publish(
    env: PluginRuntimeEnv, plugin_id: uuid.UUID, version: str
) -> EffectPluginVersionOut | list[dict[str, Any]]:
    """校验发布条件，无需复制时直接完成。Args: env, plugin_id, version。"""
    async with env.sessions.session() as session:
        plugin = await plugin_crud.get_plugin(session, plugin_id)
        if plugin is None:
            raise EffectPluginNotFound("找不到该特效插件")
        ver = await plugin_crud.get_version(session, plugin_id, version)
        if ver is None:
            raise EffectPluginNotFound("找不到该插件版本")
        if ver.runtime == "esm" and not env.esm_enabled:
            raise EffectPluginEsmDisabled("当前部署未开启 ESM 插件发布")
        should_copy = ver.status != "published" and plugin.source != "builtin"
        if should_copy:
            return list(ver.files_json or [])
        if (
            ver.status == "published"
            and plugin.status == "published"
            and plugin.latest_version == ver.version
        ):
            refs = await plugin_crud.count_references_by_versions(
                session, [ver.id]
            )
            return present_version(
                ver,
                public_base=env.public_base,
                ref_count=refs.get(ver.id, 0),
            )
        return await _complete_publish(
            session, plugin, ver, public_base=env.public_base
        )


async def publish_plugin_version(
    env: PluginRuntimeEnv,
    plugin_id: uuid.UUID,
    version: str,
    *,
    actor: str,
) -> EffectPluginVersionOut:
    """发布指定插件版本。Args: env, plugin_id, version, actor。"""
    plan = await _prepare_or_finish_publish(env, plugin_id, version)
    if isinstance(plan, EffectPluginVersionOut):
        out = plan
    else:
        await _copy_staging_to_public(env.store, plugin_id, version, plan)
        async with env.sessions.session() as session:
            plugin = await plugin_crud.get_plugin(session, plugin_id)
            ver = await plugin_crud.get_version(session, plugin_id, version)
            if plugin is None or ver is None:
                raise EffectPluginNotFound("找不到该插件版本")
            out = await _complete_publish(
                session, plugin, ver, public_base=env.public_base
            )
        await _cleanup_prefix(
            env.store, keys.effect_plugin_staging_prefix(plugin_id, version)
        )
    _logger.info(
        "effect_plugin_published",
        "特效插件版本已发布",
        plugin_id=str(plugin_id),
        version=version,
        actor=actor,
    )
    return out


async def change_plugin_version_status(
    session: AsyncSession,
    change: PluginStatusChange,
    *,
    public_base: str,
) -> EffectPluginVersionOut:
    """变更插件版本状态。Args: session, change, public_base。"""
    plugin = await plugin_crud.get_plugin(session, change.plugin_id)
    if plugin is None:
        raise EffectPluginNotFound("找不到该特效插件")
    if plugin.source == "builtin":
        raise EffectPluginBuiltinProtected("内置标准特效插件不允许停用或弃用")
    ver = await plugin_crud.get_version(
        session, change.plugin_id, change.version
    )
    if ver is None:
        raise EffectPluginNotFound("找不到该插件版本")
    if change.target_status == "deprecated" and ver.status not in (
        "published",
        "deprecated",
    ):
        raise EffectPluginConflict("只有已发布的插件版本才允许标记为弃用")
    ver.status = change.target_status
    versions = await plugin_crud.list_versions(session, change.plugin_id)
    sync_plugin_summary(plugin, versions)
    await session.flush()
    await session.refresh(ver)
    refs = await plugin_crud.count_references_by_versions(session, [ver.id])
    _logger.info(
        "effect_plugin_status_changed",
        "特效插件版本状态已变更",
        plugin_id=str(change.plugin_id),
        version=change.version,
        status=change.target_status,
        actor=change.actor,
    )
    return present_version(
        ver, public_base=public_base, ref_count=refs.get(ver.id, 0)
    )


async def delete_plugin_version(
    env: PluginRuntimeEnv,
    plugin_id: uuid.UUID,
    version: str,
    *,
    actor: str,
) -> None:
    """删除无引用的非内置插件版本。Args: env, plugin_id, version, actor。"""
    is_plugin_removed = False
    try:
        async with env.sessions.session() as session:
            plugin = await plugin_crud.get_plugin(session, plugin_id)
            if plugin is None:
                return
            if plugin.source == "builtin":
                raise EffectPluginBuiltinProtected("内置标准特效插件不允许删除")
            ver = await plugin_crud.get_version(session, plugin_id, version)
            if ver is None:
                return
            refs = await plugin_crud.list_version_references(session, ver.id)
            if refs:
                names = "、".join(
                    f"{item.asset_name}/{item.effect_name}" for item in refs[:5]
                )
                raise EffectPluginInUse(
                    f"该插件版本正被 {len(refs)} 份模型特效引用（{names}）"
                )
            await plugin_crud.remove_version(session, ver.id)
            remaining = await plugin_crud.list_versions(session, plugin_id)
            if not remaining:
                await plugin_crud.remove_plugin(session, plugin_id)
                is_plugin_removed = True
            else:
                sync_plugin_summary(plugin, remaining)
    except IntegrityError as error:
        raise EffectPluginInUse(
            "该插件版本正被模型特效引用，无法删除"
        ) from error
    await _cleanup_prefix(
        env.store, keys.effect_plugin_staging_prefix(plugin_id, version)
    )
    await _cleanup_prefix(
        env.store, keys.effect_plugin_public_prefix(plugin_id, version)
    )
    if is_plugin_removed:
        await _cleanup_prefix(env.store, keys.effect_plugin_prefix(plugin_id))
    _logger.info(
        "effect_plugin_deleted",
        "特效插件版本已删除",
        plugin_id=str(plugin_id),
        version=version,
        actor=actor,
    )


async def delete_effect_plugin(
    env: PluginRuntimeEnv,
    plugin_id: uuid.UUID,
    *,
    actor: str,
) -> None:
    """删除无引用的非内置特效插件。Args: env, plugin_id, actor。"""
    try:
        async with env.sessions.session() as session:
            plugin = await plugin_crud.get_plugin(session, plugin_id)
            if plugin is None:
                return
            if plugin.source == "builtin":
                raise EffectPluginBuiltinProtected("内置标准特效插件不允许删除")
            refs = await plugin_crud.list_plugin_references(session, plugin_id)
            if refs:
                names = "、".join(
                    f"{item.asset_name}/{item.effect_name}" for item in refs[:5]
                )
                raise EffectPluginInUse(
                    f"该特效插件正被 {len(refs)} 份模型特效引用（{names}），"
                    "请先在对应模型中删除关联特效后再删除"
                )
            version_count = len(
                await plugin_crud.list_versions(session, plugin_id)
            )
            await plugin_crud.remove_plugin(session, plugin_id)
    except IntegrityError as error:
        raise EffectPluginInUse(
            "该特效插件正被模型特效引用，无法删除"
        ) from error
    await _cleanup_prefix(env.store, keys.effect_plugin_staging_root(plugin_id))
    await _cleanup_prefix(env.store, keys.effect_plugin_prefix(plugin_id))
    _logger.info(
        "effect_plugin_removed",
        "特效插件已整包删除",
        plugin_id=str(plugin_id),
        version_count=version_count,
        actor=actor,
    )


async def read_plugin_bundle_file(
    session: AsyncSession,
    store: ObjectStore,
    plugin_id: uuid.UUID,
    version: str,
    relative_path: str,
) -> tuple[bytes, str]:
    """读取插件包内单个文件。

    Args: session, store, plugin_id, version, relative_path。
    """
    clean = posixpath.normpath(relative_path.lstrip("/"))
    if clean in ("", ".") or clean.startswith("../") or "\\" in clean:
        raise EffectPluginArchiveInvalid("非法插件文件路径")
    ver = await plugin_crud.get_version(session, plugin_id, version)
    if ver is None:
        raise EffectPluginNotFound("找不到该插件版本")
    matched = next(
        (item for item in (ver.files_json or []) if item.get("path") == clean),
        None,
    )
    if matched is None:
        raise EffectPluginNotFound("插件包内找不到该文件")
    content_type = str(
        matched.get("content_type") or "application/octet-stream"
    )
    candidates = (
        [
            keys.effect_plugin_public_key(plugin_id, version, clean),
            keys.effect_plugin_staging_key(plugin_id, version, clean),
        ]
        if ver.status in ("published", "deprecated")
        else [
            keys.effect_plugin_staging_key(plugin_id, version, clean),
            keys.effect_plugin_public_key(plugin_id, version, clean),
        ]
    )
    if session.in_transaction():
        await session.commit()
    for key in candidates:
        try:
            return await store.get_bytes(key), content_type
        except ObjectNotFound:
            continue
        except ObjectStoreError as error:
            raise AssetStoreUnavailable("读取插件文件失败") from error
    raise EffectPluginNotFound("对象存储中找不到该插件文件")
