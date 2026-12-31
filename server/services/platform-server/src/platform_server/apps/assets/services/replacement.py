"""提供三维模型重新上传、版本切换与模型文件解析能力。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit
from lib.logging import get_logger
from lib.objectstore import (
    ObjectChanged,
    ObjectNotFound,
    ObjectStat,
    ObjectStore,
    ObjectStoreError,
    UploadLimits,
)
from lib.utils.ids import uuid7
from platform_server.apps.assets import crud, keys, variants
from platform_server.apps.assets.crud.asset import (
    ContentWrite,
    model_content,
    switch_content,
)
from platform_server.apps.assets.errors import (
    AssetNotCompressible,
    AssetNotFound,
    AssetReplaceConflict,
    AssetStoreUnavailable,
    AssetTypeRejected,
    AssetUploadMissing,
)
from platform_server.apps.assets.kinds import MIN_UPLOAD_BYTES
from platform_server.apps.assets.models import Asset
from platform_server.apps.assets.schemas.asset import (
    AssetOut,
    ReplaceUploadIn,
    UploadTicketOut,
)
from platform_server.apps.assets.services.asset_service import (
    UPLOAD_TTL_S,
    UploadRequest,
    checked_upload_spec,
    present_asset,
    request_recompression,
)
from platform_server.apps.assets.services.upload_content import (
    check_upload_content,
)
from platform_server.sessions import Sessions

_logger = get_logger("platform.assets.replacement")

__all__ = [
    "Sessions",
    "presign_replacement",
    "replace_content",
    "resolve_model",
]


async def _require_model(session: AsyncSession, asset_id: uuid.UUID) -> Asset:
    """确认目标素材存在且为三维模型并返回记录。

    Args: session, asset_id。
    """
    found = await crud.get(session, asset_id)
    if found is None:
        raise AssetNotFound("素材不存在")
    if found.kind != "model":
        raise AssetNotCompressible("只有三维模型支持重新上传")
    return found


async def _model(sessions: Sessions, asset_id: uuid.UUID) -> None:
    """读取并确认目标素材为三维模型。

    Args: sessions, asset_id。
    """
    async with sessions.session() as session:
        await _require_model(session, asset_id)


async def presign_replacement(
    sessions: Sessions,
    store: ObjectStore,
    asset_id: uuid.UUID,
    request: UploadRequest,
) -> UploadTicketOut:
    """签发只用于此模型的新版本凭证。

    Args: sessions, store, asset_id, request。"""
    await _model(sessions, asset_id)
    if request.kind != "model":
        raise AssetTypeRejected("重新上传必须选择三维模型")
    spec = checked_upload_spec(
        "model", request.content_type, request.size_bytes
    )
    upload_id = uuid7()
    try:
        ticket = await store.presign_post(
            keys.replacement_key(asset_id, upload_id),
            content_type=request.content_type,
            limits=UploadLimits(
                min_bytes=MIN_UPLOAD_BYTES, max_bytes=spec.max_bytes
            ),
            ttl_s=UPLOAD_TTL_S,
        )
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error
    return UploadTicketOut(
        asset_id=upload_id,
        url=ticket.url,
        fields=ticket.fields,
        expires_seconds=ticket.expires_seconds,
    )


async def _read_stage(store: ObjectStore, key: str) -> ObjectStat | None:
    """读取暂存对象的元数据信息。

    Args: store, key。
    """
    try:
        return await store.stat(key)
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error


async def _prepare(
    store: ObjectStore,
    asset_id: uuid.UUID,
    upload_id: uuid.UUID,
    stat: ObjectStat,
) -> ContentWrite:
    """校验并准备待切换的新模型内容版本。

    Args: store, asset_id, upload_id, stat。
    """
    revision = uuid7()
    try:
        checked_upload_spec("model", stat.content_type, stat.size_bytes)
        await check_upload_content(store, stat)
        await store.copy(
            stat.key,
            keys.revision_key(asset_id, revision),
            expected_etag=stat.etag,
        )
        copied = await store.stat(keys.revision_key(asset_id, revision))
        if copied is None or copied != ObjectStat(
            key=copied.key,
            size_bytes=stat.size_bytes,
            content_type=stat.content_type,
            etag=stat.etag,
        ):
            raise AssetUploadMissing("上传内容发生变化，请重新上传")
        return ContentWrite(upload_id=upload_id, revision=revision, stat=copied)
    except (ObjectChanged, ObjectNotFound) as error:
        raise AssetUploadMissing("上传内容发生变化，请重新上传") from error
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error


async def _replay(
    session: AsyncSession,
    asset_id: uuid.UUID,
    upload_id: uuid.UUID,
    *,
    checksum: str | None = None,
) -> AssetOut | None:
    """查询指定上传是否已完成替换并返回当前素材。

    Args: session, asset_id, upload_id, checksum。
    """
    current = await crud.get(session, asset_id)
    if current is None or current.content_upload_id != upload_id:
        return None
    if checksum is not None and current.checksum != checksum:
        return None
    return await present_asset(session, current)


async def _prepare_or_replay(
    sessions: Sessions,
    store: ObjectStore,
    asset_id: uuid.UUID,
    upload_id: uuid.UUID,
) -> ContentWrite | AssetOut:
    """准备新内容版本或复用同一上传的已完成结果。

    Args: sessions, store, asset_id, upload_id。
    """
    key = keys.replacement_key(asset_id, upload_id)
    stat = await _read_stage(store, key)
    try:
        if stat is None:
            raise AssetUploadMissing("没有收到替换文件，请重新上传")
        return await _prepare(store, asset_id, upload_id, stat)
    except AssetUploadMissing as error:
        if stat is not None and not isinstance(error.__cause__, ObjectNotFound):
            raise
        async with sessions.session() as session:
            saved = await _replay(
                session,
                asset_id,
                upload_id,
                checksum=stat.etag if stat else None,
            )
        if saved is None:
            raise
        return saved


async def _discard_revision(
    store: ObjectStore, asset_id: uuid.UUID, key: str
) -> None:
    """清理未生效的模型修订对象，失败仅记录告警。

    Args: store, asset_id, key。
    """
    try:
        await store.delete(key)
    except ObjectStoreError as error:
        _logger.warning(
            "asset_replacement_revision_cleanup_failed",
            "模型替换失败后清理孤儿修订对象失败",
            asset_id=str(asset_id),
            key=key,
            error=error,
        )


async def replace_content(
    sessions: Sessions,
    store: ObjectStore,
    asset_id: uuid.UUID,
    body: ReplaceUploadIn,
) -> AssetOut:
    """校验并发布新版本，成功提交后回收这次替换的暂存件。

    Args: sessions, store, asset_id, body。
    """
    async with sessions.session() as session:
        current = await _require_model(session, asset_id)
        if current.content_upload_id == body.upload_id:
            return await present_asset(session, current)
    prepared = await _prepare_or_replay(
        sessions, store, asset_id, body.upload_id
    )
    if isinstance(prepared, AssetOut):
        return prepared
    revision_key = keys.revision_key(asset_id, prepared.revision)
    try:
        async with sessions.session() as session:
            if not await switch_content(
                session, asset_id, body.expected_checksum, prepared
            ):
                saved = await _replay(session, asset_id, body.upload_id)
                if saved is not None:
                    return saved
                raise AssetReplaceConflict(
                    "模型已被其他上传更新，请刷新素材后再试"
                )
            result = await request_recompression(session, asset_id)
            key = keys.replacement_key(asset_id, body.upload_id)
            after_commit(session, lambda: store.delete(key))
            return result
    except Exception:
        await _discard_revision(store, asset_id, revision_key)
        raise


async def resolve_model(
    session: AsyncSession, asset_id: uuid.UUID, variant: str
) -> str:
    """解析公开模型字节，未就绪的派生档使用当前原件。

    Args: session, asset_id, variant。"""
    if variant not in variants.MODEL_VARIANTS:
        raise AssetNotFound("模型不存在")
    content = await model_content(session, asset_id, variant)
    if content is None:
        raise AssetNotFound("模型不存在")
    revision, ready = content
    if variant != variants.ORIGINAL and not ready:
        variant = variants.ORIGINAL
    return keys.revision_key(asset_id, revision, variant)
