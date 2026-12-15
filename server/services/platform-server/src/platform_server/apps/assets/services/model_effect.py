"""模型特效的业务层：校验特效包、写入对象存储并落库元数据。"""

import hashlib
import json
import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStore, ObjectStoreError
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
    """校验并序列化好的特效包字节与摘要。"""

    payload: bytes
    checksum: str
    manifest: ModelEffectManifestOut


def _serialize_definition(
    definition: ModelEffectDefinitionIn,
) -> _PreparedEffect:
    raw = json.dumps(
        definition.model_dump(mode="json", by_alias=True, exclude_none=True),
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")
    if len(raw) > MAX_EFFECT_BYTES:
        raise ModelEffectInvalid("特效文件体积超出 2 MiB 上限")
    return _PreparedEffect(
        payload=raw,
        checksum=hashlib.sha256(raw).hexdigest(),
        manifest=extract_manifest(definition),
    )


def _present(row: AssetModelEffect) -> ModelEffectOut:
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
    asset = await crud.get(session, asset_id)
    if asset is None:
        raise AssetNotFound("找不到该素材")
    if asset.kind != "model":
        raise ModelEffectInvalid("只有三维模型素材支持挂载特效文件")


async def list_model_effects(
    session: AsyncSession, asset_id: uuid.UUID
) -> list[ModelEffectOut]:
    """列出一个三维模型素材的全部特效文件。

    Args: session, asset_id。
    """
    await _require_model_asset(session, asset_id)
    rows = await crud.asset_effect.list_for_asset(session, asset_id)
    return [_present(row) for row in rows]


async def read_model_effect(
    session: AsyncSession, asset_id: uuid.UUID, effect_id: uuid.UUID
) -> ModelEffectOut:
    """读取单个模型特效的元信息与清单。

    Args: session, asset_id, effect_id。
    """
    row = await crud.asset_effect.get_for_asset(session, asset_id, effect_id)
    if row is None:
        raise ModelEffectNotFound("找不到该模型特效")
    return _present(row)


async def _write_object(store: ObjectStore, key: str, payload: bytes) -> None:
    try:
        await store.put_bytes(key, payload, content_type="application/json")
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error


async def _delete_object(store: ObjectStore, key: str) -> None:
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
    """校验特效包、写入对象存储并落库元数据行。

    Args: sessions, store, asset_id, body, actor。
    """
    async with sessions.session() as session:
        await _require_model_asset(session, asset_id)
    prepared = _serialize_definition(body.definition)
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
            return _present(row)
    except Exception:
        await _best_effort_delete(store, obj_key)
        raise


def _build_patch(
    body: ModelEffectUpdateIn, prepared: _PreparedEffect | None
) -> ModelEffectPatch:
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


async def update_model_effect(
    sessions: Sessions,
    store: ObjectStore,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
    body: ModelEffectUpdateIn,
) -> ModelEffectOut:
    """改名、改说明或替换模型特效正文。

    Args: sessions, store, asset_id, effect_id, body。
    """
    async with sessions.session() as session:
        existing = await crud.asset_effect.get_for_asset(
            session, asset_id, effect_id
        )
        if existing is None:
            raise ModelEffectNotFound("找不到该模型特效")
    prepared = (
        _serialize_definition(body.definition)
        if body.definition is not None
        else None
    )
    if prepared is not None:
        await _write_object(
            store, keys.model_effect_key(asset_id, effect_id), prepared.payload
        )
    async with sessions.session() as session:
        row = await crud.asset_effect.get_for_asset(
            session, asset_id, effect_id
        )
        if row is None:
            raise ModelEffectNotFound("找不到该模型特效")
        saved = await crud.asset_effect.apply_patch(
            session, row, _build_patch(body, prepared)
        )
        return _present(saved)


async def delete_model_effect(
    sessions: Sessions,
    store: ObjectStore,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
) -> None:
    """删除一个模型特效：先删对象存储字节，再删数据库行。幂等返回。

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
    try:
        await store.delete(key)
    except ObjectStoreError:
        return
