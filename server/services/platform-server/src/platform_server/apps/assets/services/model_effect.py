"""提供模型特效的校验、读写、插件引用同步与删除业务能力。"""

import hashlib
import json
import uuid
from dataclasses import dataclass
from typing import Any, cast

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectNotFound, ObjectStore, ObjectStoreError
from lib.utils.ids import uuid7
from platform_server.apps.assets import crud, keys
from platform_server.apps.assets.crud.asset_effect import (
    ModelEffectPatch,
    ModelEffectWrite,
)
from platform_server.apps.assets.errors import (
    AssetNotFound,
    AssetStoreUnavailable,
    ModelEffectInvalid,
    ModelEffectNotFound,
)
from platform_server.apps.assets.models.asset_effect import AssetModelEffect
from platform_server.apps.assets.models.effect_plugin import (
    EffectPlugin,
    EffectPluginVersion,
)
from platform_server.apps.assets.schemas.effect import (
    MAX_EFFECT_BYTES,
    ModelEffectCreateIn,
    ModelEffectDefinitionIn,
    ModelEffectManifestOut,
    ModelEffectOut,
    ModelEffectUpdateIn,
    extract_manifest,
)
from platform_server.apps.assets.services.replacement import Sessions


@dataclass(frozen=True)
class _PreparedEffect:
    """校验并序列化好的特效包字节、摘要与引用的插件版本列表。"""

    payload: bytes
    checksum: str
    manifest: ModelEffectManifestOut
    plugin_version_ids: tuple[uuid.UUID, ...]


async def _resolve_plugin_refs(
    session: AsyncSession, definition: ModelEffectDefinitionIn
) -> tuple[
    dict[tuple[str, str], tuple[EffectPlugin, EffectPluginVersion]],
    list[uuid.UUID],
]:
    """解析并校验特效定义引用的插件版本。

    Args: session, definition。
    """
    if not definition.plugins:
        return {}, []
    pairs = [
        (item.plugin_slug, item.plugin_version) for item in definition.plugins
    ]
    resolved = await crud.effect_plugin.resolve_versions_by_pairs(
        session, pairs
    )
    version_ids: list[uuid.UUID] = []
    for item in definition.plugins:
        pair = (item.plugin_slug, item.plugin_version)
        matched = resolved.get(pair)
        if matched is None:
            raise ModelEffectInvalid(
                f"找不到特效插件 {item.plugin_slug}@{item.plugin_version}"
            )
        _, ver = matched
        if ver.status not in ("published", "deprecated"):
            raise ModelEffectInvalid(
                f"特效插件 {item.plugin_slug}@{item.plugin_version}"
                " 尚未发布或已停用，不可绑定到模型"
            )
        version_ids.append(ver.id)
    return resolved, version_ids


def _enrich_v2_plugins(
    dumped: dict[str, Any],
    resolved: dict[tuple[str, str], tuple[EffectPlugin, EffectPluginVersion]],
) -> None:
    """向特效定义中的插件引用条目补齐插件元数据。

    Args: dumped, resolved。
    """
    raw_plugins = dumped.get("plugins")
    if not isinstance(raw_plugins, list):
        return
    for raw_item in cast(list[object], raw_plugins):
        if not isinstance(raw_item, dict):
            continue
        item = cast(dict[str, Any], raw_item)
        pair = (
            str(item.get("pluginSlug", "")),
            str(item.get("pluginVersion", "")),
        )
        matched = resolved.get(pair)
        if matched is None:
            continue
        plugin, ver = matched
        item["pluginId"] = str(plugin.id)
        item["runtime"] = ver.runtime
        item["entryFile"] = ver.entry_file
        item["checksum"] = ver.checksum
        item["source"] = plugin.source
        item["files"] = [
            {"path": str(f.get("path", "")), "sha256": str(f.get("sha256", ""))}
            for f in (ver.files_json or [])
        ]


def _serialize_definition(
    definition: ModelEffectDefinitionIn,
    resolved: (
        dict[tuple[str, str], tuple[EffectPlugin, EffectPluginVersion]] | None
    ) = None,
    version_ids: list[uuid.UUID] | None = None,
) -> _PreparedEffect:
    """序列化并校验特效定义内容。

    Args: definition, resolved, version_ids。
    """
    dumped = definition.model_dump(
        mode="json", by_alias=True, exclude_none=True
    )
    if definition.plugins and resolved:
        _enrich_v2_plugins(dumped, resolved)
    try:
        raw = json.dumps(
            dumped,
            ensure_ascii=False,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")
    except ValueError as error:
        raise ModelEffectInvalid("特效定义包含非法非有限数值") from error
    if len(raw) > MAX_EFFECT_BYTES:
        raise ModelEffectInvalid("特效文件体积超出 2 MiB 上限")
    return _PreparedEffect(
        payload=raw,
        checksum=hashlib.sha256(raw).hexdigest(),
        manifest=extract_manifest(definition),
        plugin_version_ids=tuple(version_ids or ()),
    )


def _present(row: AssetModelEffect) -> ModelEffectOut:
    """将模型特效记录转换为对外响应模型。

    Args: row。
    """
    manifest = ModelEffectManifestOut.model_validate(row.manifest_json or {})
    return ModelEffectOut(
        id=row.id,
        asset_id=row.asset_id,
        name=row.name,
        description=row.description,
        schema_version=row.schema_version,
        size_bytes=row.size_bytes,
        checksum=row.checksum,
        manifest=manifest,
        created_at=row.created_at,
        updated_at=row.updated_at,
        created_by=row.created_by,
    )


async def _require_model_asset(
    session: AsyncSession, asset_id: uuid.UUID
) -> None:
    """确认目标素材存在且为三维模型类型。

    Args: session, asset_id。
    """
    asset = await crud.get(session, asset_id)
    if asset is None:
        raise AssetNotFound("找不到该素材")
    if asset.kind != "model":
        raise ModelEffectInvalid("只有三维模型素材支持挂载特效文件")


async def list_model_effects(
    session: AsyncSession, asset_id: uuid.UUID
) -> list[ModelEffectOut]:
    """列出一个三维模型素材的全部特效文件。Args: session, asset_id。"""
    await _require_model_asset(session, asset_id)
    rows = await crud.asset_effect.list_for_asset(session, asset_id)
    return [_present(row) for row in rows]


async def read_model_effect(
    session: AsyncSession, asset_id: uuid.UUID, effect_id: uuid.UUID
) -> ModelEffectOut:
    """读取单个模型特效的元信息与清单。Args: session, asset_id, effect_id。"""
    row = await crud.asset_effect.get_for_asset(session, asset_id, effect_id)
    if row is None:
        raise ModelEffectNotFound("找不到该模型特效")
    return _present(row)


async def read_model_effect_definition(
    session: AsyncSession,
    store: ObjectStore,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
) -> dict[str, Any]:
    """读取单个模型特效的完整定义内容。

    Args: session, store, asset_id, effect_id。
    """
    row = await crud.asset_effect.get_for_asset(session, asset_id, effect_id)
    if row is None:
        raise ModelEffectNotFound("找不到该模型特效")
    if session.in_transaction():
        await session.commit()
    try:
        raw = await store.get_bytes(keys.model_effect_key(asset_id, effect_id))
    except ObjectNotFound as error:
        raise ModelEffectNotFound("对象存储中找不到该特效文件") from error
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error
    parsed = json.loads(raw.decode("utf-8"))
    if not isinstance(parsed, dict):
        raise ModelEffectInvalid("已存储的特效文件结构损坏")
    return cast(dict[str, Any], parsed)


async def _write_object(store: ObjectStore, key: str, payload: bytes) -> None:
    """将特效定义字节写入对象存储。

    Args: store, key, payload。
    """
    try:
        await store.put_bytes(key, payload, content_type="application/json")
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error


async def _copy_object(
    store: ObjectStore, source_key: str, target_key: str
) -> None:
    """复制对象存储中的特效定义文件。

    Args: store, source_key, target_key。
    """
    try:
        await store.copy(source_key, target_key)
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error


async def _delete_object(store: ObjectStore, key: str) -> None:
    """删除对象存储中的指定特效文件。

    Args: store, key。
    """
    try:
        await store.delete(key)
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error


async def create_model_effect(
    sessions: Sessions,
    store: ObjectStore,
    asset_id: uuid.UUID,
    body: ModelEffectCreateIn,
    actor: str,
) -> ModelEffectOut:
    """创建模型特效并同步关联插件引用。

    Args: sessions, store, asset_id, body, actor。
    """
    async with sessions.session() as session:
        await _require_model_asset(session, asset_id)
        resolved, version_ids = await _resolve_plugin_refs(
            session, body.definition
        )
    prepared = _serialize_definition(body.definition, resolved, version_ids)
    effect_id = uuid7()
    obj_key = keys.model_effect_key(asset_id, effect_id)
    await _write_object(store, obj_key, prepared.payload)
    try:
        async with sessions.session() as session:
            row = await crud.asset_effect.insert(
                session,
                ModelEffectWrite(
                    effect_id=effect_id,
                    asset_id=asset_id,
                    name=body.name,
                    description=body.description or body.definition.description,
                    schema_version=body.definition.schema_version,
                    size_bytes=len(prepared.payload),
                    checksum=prepared.checksum,
                    manifest_json=prepared.manifest.model_dump(mode="json"),
                    created_by=actor,
                ),
            )
            if prepared.plugin_version_ids:
                await crud.effect_plugin.replace_effect_plugin_refs(
                    session, row.id, list(prepared.plugin_version_ids)
                )
            return _present(row)
    except Exception:
        await _best_effort_delete(store, obj_key)
        raise


def _build_patch(
    body: ModelEffectUpdateIn, prepared: _PreparedEffect | None
) -> ModelEffectPatch:
    """构建模型特效更新补丁对象。

    Args: body, prepared。
    """
    return ModelEffectPatch(
        name=body.name,
        description=body.description,
        schema_version=(
            body.definition.schema_version
            if body.definition is not None
            else None
        ),
        size_bytes=len(prepared.payload) if prepared is not None else None,
        checksum=prepared.checksum if prepared is not None else None,
        manifest_json=(
            prepared.manifest.model_dump(mode="json")
            if prepared is not None
            else None
        ),
    )


@dataclass(frozen=True)
class _UpdateRollback:
    """发布对象存储失败时用于补偿恢复数据库行的前快照。"""

    expected_checksum: str
    previous_patch: ModelEffectPatch
    previous_version_ids: tuple[uuid.UUID, ...]


def _snapshot_patch(row: AssetModelEffect) -> ModelEffectPatch:
    """提取模型特效记录的回滚补丁快照。

    Args: row。
    """
    return ModelEffectPatch(
        name=row.name,
        description=row.description,
        schema_version=row.schema_version,
        size_bytes=row.size_bytes,
        checksum=row.checksum,
        manifest_json=dict(row.manifest_json or {}),
    )


async def _apply_update_tx(
    sessions: Sessions,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
    body: ModelEffectUpdateIn,
    prepared: _PreparedEffect | None,
) -> tuple[ModelEffectOut, _UpdateRollback | None]:
    """在事务内应用模型特效元数据与插件引用更新。

    Args: sessions, asset_id, effect_id, body, prepared。
    """
    try:
        async with sessions.session() as session:
            row = await crud.asset_effect.get_for_asset(
                session, asset_id, effect_id, should_lock=True
            )
            if row is None:
                raise ModelEffectNotFound("找不到该模型特效")
            rollback: _UpdateRollback | None = None
            if prepared is not None:
                prev_ids = (
                    await crud.effect_plugin.list_effect_plugin_version_ids(
                        session, row.id
                    )
                )
                rollback = _UpdateRollback(
                    expected_checksum=prepared.checksum,
                    previous_patch=_snapshot_patch(row),
                    previous_version_ids=tuple(prev_ids),
                )
            saved = await crud.asset_effect.apply_patch(
                session, row, _build_patch(body, prepared)
            )
            if prepared is not None:
                await crud.effect_plugin.replace_effect_plugin_refs(
                    session, saved.id, list(prepared.plugin_version_ids)
                )
            return _present(saved), rollback
    except IntegrityError as error:
        raise ModelEffectInvalid(
            "引用的特效插件版本已被删除或不可用"
        ) from error


async def _compensate_update(
    sessions: Sessions,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
    rollback: _UpdateRollback,
) -> None:
    """按前快照补偿恢复模型特效元数据与插件引用。

    Args: sessions, asset_id, effect_id, rollback。
    """
    try:
        async with sessions.session() as session:
            row = await crud.asset_effect.get_for_asset(
                session, asset_id, effect_id, should_lock=True
            )
            if row is None or row.checksum != rollback.expected_checksum:
                return
            await crud.asset_effect.apply_patch(
                session, row, rollback.previous_patch
            )
            await crud.effect_plugin.replace_effect_plugin_refs(
                session, row.id, list(rollback.previous_version_ids)
            )
    except Exception:
        return


async def update_model_effect(
    sessions: Sessions,
    store: ObjectStore,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
    body: ModelEffectUpdateIn,
) -> ModelEffectOut:
    """更新模型特效信息、正文及插件引用。

    Args: sessions, store, asset_id, effect_id, body。
    """
    resolved: dict[
        tuple[str, str], tuple[EffectPlugin, EffectPluginVersion]
    ] = {}
    version_ids: list[uuid.UUID] = []
    async with sessions.session() as session:
        existing = await crud.asset_effect.get_for_asset(
            session, asset_id, effect_id
        )
        if existing is None:
            raise ModelEffectNotFound("找不到该模型特效")
        if body.definition is not None:
            resolved, version_ids = await _resolve_plugin_refs(
                session, body.definition
            )
    prepared = (
        _serialize_definition(body.definition, resolved, version_ids)
        if body.definition is not None
        else None
    )
    staging_key: str | None = None
    if prepared is not None:
        staging_key = keys.model_effect_staging_key(
            asset_id, effect_id, uuid7()
        )
        await _write_object(store, staging_key, prepared.payload)
    try:
        result, rollback = await _apply_update_tx(
            sessions, asset_id, effect_id, body, prepared
        )
    except Exception:
        if staging_key is not None:
            await _best_effort_delete(store, staging_key)
        raise
    if staging_key is not None:
        try:
            await _copy_object(
                store, staging_key, keys.model_effect_key(asset_id, effect_id)
            )
        except AssetStoreUnavailable:
            if rollback is not None:
                await _compensate_update(
                    sessions, asset_id, effect_id, rollback
                )
            raise
        finally:
            await _best_effort_delete(store, staging_key)
    return result


async def delete_model_effect(
    sessions: Sessions,
    store: ObjectStore,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
) -> None:
    """幂等删除指定模型特效及其关联文件。

    Args: sessions, store, asset_id, effect_id。
    """
    async with sessions.session() as session:
        existing = await crud.asset_effect.get_for_asset(
            session, asset_id, effect_id
        )
    if existing is None:
        return
    await _delete_object(store, keys.model_effect_key(asset_id, effect_id))
    async with sessions.session() as session:
        await crud.asset_effect.remove(session, asset_id, effect_id)


async def _best_effort_delete(store: ObjectStore, key: str) -> None:
    """尝试删除对象存储文件并忽略存储异常。

    Args: store, key。
    """
    try:
        await store.delete(key)
    except ObjectStoreError:
        return
