"""提供素材上传、查询、重命名、重压缩与删除服务。"""

import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit
from lib.logging import get_logger
from lib.objectstore import (
    ObjectStat,
    ObjectStore,
    ObjectStoreError,
    PresignedPost,
    UploadLimits,
)
from lib.utils.ids import uuid7
from platform_server.apps.assets import crud, keys
from platform_server.apps.assets import variants as variant_catalog
from platform_server.apps.assets.errors import (
    AssetKindUnknown,
    AssetNotCompressible,
    AssetNotFound,
    AssetStoreUnavailable,
    AssetTooLarge,
    AssetTypeRejected,
    AssetUploadMissing,
)
from platform_server.apps.assets.kinds import (
    MIN_UPLOAD_BYTES,
    KindSpec,
    kinds,
)
from platform_server.apps.assets.kinds import spec_of as kind_spec_of
from platform_server.apps.assets.models import Asset, AssetModelVariant
from platform_server.apps.assets.refs import asset_ref
from platform_server.apps.assets.schemas import (
    AssetKindOut,
    AssetOut,
    AssetVariantOut,
    UploadTicketOut,
)
from platform_server.apps.assets.services.initial_publication import (
    PublicationClaim,
    claim_upload,
    discard_candidate,
    publish_original,
    read_claim,
)
from platform_server.apps.assets.services.upload_content import (
    check_upload_content,
)

_logger = get_logger("platform.assets")

UPLOAD_TTL_S = 900  # 上传凭证有效时长（秒）
_SIZE_STEP = 1024  # 字节单位换算步长
_SIZE_UNITS = ("B", "KB", "MB", "GB")  # 字节容量显示单位


@dataclass(frozen=True)
class UploadRequest:
    """表示申请素材直传凭证的输入参数。"""

    kind: str
    content_type: str
    size_bytes: int


@dataclass(frozen=True)
class FinalizeRequest:
    """表示确认素材直传完成的输入参数。"""

    name: str
    actor: str


def checked_upload_spec(
    kind: str, content_type: str, size_bytes: int
) -> KindSpec:
    """校验素材类型、MIME 与大小并返回对应规格。

    Args: kind, content_type, size_bytes。
    """
    spec = kind_spec_of(kind)
    if spec is None:
        raise AssetKindUnknown(f"没有「{kind}」这类素材")
    if not spec.accepts(content_type):
        raise AssetTypeRejected(f"{spec.label}不接受 {content_type} 这种文件")
    if size_bytes > spec.max_bytes:
        raise _too_large(spec, size_bytes)
    return spec


def _too_large(spec: KindSpec, size_bytes: int) -> AssetTooLarge:
    """构造文件超限异常信息。

    Args: spec, size_bytes。
    """
    return AssetTooLarge(
        f"{spec.label}最大 {_size_text(spec.max_bytes)}"
        f"（这个文件 {_size_text(size_bytes)}）"
    )


def _size_text(size_bytes: int) -> str:
    """将字节数格式化为可读容量文本。

    Args: size_bytes。
    """
    value = float(size_bytes)
    for unit in _SIZE_UNITS[:-1]:
        if value < _SIZE_STEP:
            return _number_text(value, unit)
        value /= _SIZE_STEP
    return _number_text(value, _SIZE_UNITS[-1])


def _number_text(value: float, unit: str) -> str:
    """格式化数值及其容量单位。

    Args: value, unit。
    """
    if value.is_integer():
        return f"{int(value)} {unit}"
    return f"{value:.1f} {unit}"


def kind_catalog() -> list[AssetKindOut]:
    """返回全部已登记素材类型的目录信息。"""
    catalog: list[AssetKindOut] = []
    for kind in kinds():
        spec = kind_spec_of(kind)
        if spec is None:  # pragma: no cover - 目录自洽，取不到即代码错
            continue
        catalog.append(
            AssetKindOut(
                kind=spec.kind,
                label=spec.label,
                content_types=list(spec.content_types),
                max_bytes=spec.max_bytes,
            )
        )
    return catalog


async def presign_upload(
    store: ObjectStore, request: UploadRequest
) -> UploadTicketOut:
    """校验请求并签发素材直传凭证。

    Args: store, request。
    """
    spec = checked_upload_spec(
        request.kind, request.content_type, request.size_bytes
    )
    asset_id = uuid7()
    ticket = await _presign(store, asset_id, request, spec)
    return UploadTicketOut(
        asset_id=asset_id,
        url=ticket.url,
        fields=ticket.fields,
        expires_seconds=ticket.expires_seconds,
    )


async def _presign(
    store: ObjectStore,
    asset_id: uuid.UUID,
    request: UploadRequest,
    spec: KindSpec,
) -> PresignedPost:
    """向对象存储申请直传凭证。

    Args: store, asset_id, request, spec。
    """
    try:
        return await store.presign_post(
            keys.staging_key(request.kind, asset_id),
            content_type=request.content_type,
            limits=UploadLimits(
                min_bytes=MIN_UPLOAD_BYTES, max_bytes=spec.max_bytes
            ),
            ttl_s=UPLOAD_TTL_S,
        )
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error


async def finalize_upload(
    session: AsyncSession,
    store: ObjectStore,
    asset_id: uuid.UUID,
    finalize: FinalizeRequest,
) -> AssetOut:
    """确认直传完成并登记素材元信息。

    Args: session, store, asset_id, finalize。
    """
    existing = await crud.get(session, asset_id)
    if existing is not None:
        return await present_asset(session, existing)
    await session.rollback()
    claim = await _find_or_claim(store, asset_id)
    stat = await publish_original(store, asset_id, claim)
    await crud.insert_if_absent(
        session,
        crud.AssetWrite(
            asset_id=asset_id,
            kind=claim.kind,
            name=finalize.name,
            content_type=stat.content_type,
            size_bytes=stat.size_bytes,
            checksum=stat.etag,
            created_by=finalize.actor,
        ),
    )
    saved = await _settled(session, asset_id, claim.kind)
    after_commit(session, lambda: discard_candidate(store, claim.candidate.key))
    return saved


async def _find_or_claim(
    store: ObjectStore, asset_id: uuid.UUID
) -> PublicationClaim:
    """查找待确认的上传对象并确定发布内容。

    Args: store, asset_id。
    """
    existing = await read_claim(store, asset_id)
    if existing is not None:
        return existing
    found = await _find_staged(store, asset_id) or await _find_promoted(
        store, asset_id
    )
    if found is None:
        raise AssetUploadMissing("没有收到上传的文件，请重新上传")
    kind, stat = found
    checked_upload_spec(kind, stat.content_type, stat.size_bytes)
    await check_upload_content(store, stat)
    return await claim_upload(store, asset_id, kind, stat)


async def _settled(
    session: AsyncSession, asset_id: uuid.UUID, kind: str
) -> AssetOut:
    """完成素材落库后的状态初始化并返回详情。

    Args: session, asset_id, kind。
    """
    if kind == "model":
        await crud.asset_variant.seed_pending(
            session, asset_id, variant_catalog.derived()
        )
    await session.flush()
    saved = await crud.get(session, asset_id)
    if saved is None:  # pragma: no cover - 刚插进去就取不到即数据库错
        raise AssetNotFound("素材落库失败")
    return await present_asset(session, saved)


def needs_compression(asset: AssetOut) -> bool:
    """判断指定素材是否需要生成压缩档。

    Args: asset。
    """
    return asset.kind == "model"


async def _find_staged(
    store: ObjectStore, asset_id: uuid.UUID
) -> tuple[str, ObjectStat] | None:
    """在暂存区域查找指定素材对象。

    Args: store, asset_id。
    """
    for kind in kinds():
        key = keys.staging_key(kind, asset_id)
        stat = await _stat(store, key)
        if stat is not None:
            return kind, stat
    return None


async def _find_promoted(
    store: ObjectStore, asset_id: uuid.UUID
) -> tuple[str, ObjectStat] | None:
    """在正式区域查找指定素材对象。

    Args: store, asset_id。
    """
    for kind in kinds():
        stat = await _stat(store, keys.object_key(kind, asset_id))
        if stat is not None:
            return kind, stat
    return None


async def _stat(store: ObjectStore, key: str) -> ObjectStat | None:
    """查询对象存储中指定键的元信息。

    Args: store, key。
    """
    try:
        return await store.stat(key)
    except ObjectStoreError as error:
        raise AssetStoreUnavailable("素材服务暂时不可用") from error


async def read_asset(session: AsyncSession, asset_id: uuid.UUID) -> AssetOut:
    """查询单个素材详情，不存在时抛出异常。

    Args: session, asset_id。
    """
    found = await crud.get(session, asset_id)
    if found is None:
        raise AssetNotFound("素材不存在")
    return await present_asset(session, found)


async def list_assets(
    session: AsyncSession,
    *,
    kind: str | None,
    keyword: str | None,
    limit: int,
    offset: int,
) -> list[AssetOut]:
    """按类型与关键词分页查询素材列表。

    Args: session, kind, keyword, limit, offset。
    """
    if kind is not None and kind_spec_of(kind) is None:
        raise AssetKindUnknown(f"没有「{kind}」这类素材")
    trimmed = keyword.strip() if keyword is not None else ""
    rows = await crud.list_by_kind(
        session,
        kind=kind,
        keyword=trimmed or None,
        limit=limit,
        offset=offset,
    )
    model_ids = [row.id for row in rows if row.kind == "model"]
    found = await crud.asset_variant.list_for_assets(session, model_ids)
    effect_counts = await crud.asset_effect.count_for_assets(session, model_ids)
    by_asset: dict[uuid.UUID, list[AssetModelVariant]] = {}
    for item in found:
        by_asset.setdefault(item.asset_id, []).append(item)
    return [
        _present(
            row,
            by_asset.get(row.id, []),
            effect_count=effect_counts.get(row.id, 0),
        )
        for row in rows
    ]


async def rename_asset(
    session: AsyncSession, asset_id: uuid.UUID, name: str
) -> AssetOut:
    """更新素材显示名并返回最新详情。

    Args: session, asset_id, name。
    """
    found = await crud.get(session, asset_id)
    if found is None:
        raise AssetNotFound("素材不存在")
    await crud.rename(session, asset_id, name)
    await session.flush()
    await session.refresh(found)
    return await present_asset(session, found)


async def request_recompression(
    session: AsyncSession, asset_id: uuid.UUID
) -> AssetOut:
    """将模型素材的压缩档重置为待处理状态。

    Args: session, asset_id。
    """
    found = await crud.get(session, asset_id)
    if found is None:
        raise AssetNotFound("素材不存在")
    if found.kind != "model":
        raise AssetNotCompressible("只有三维模型才有压缩档")
    names = variant_catalog.derived()
    await crud.asset_variant.seed_pending(session, asset_id, names)
    await crud.asset_variant.reset_for_retry(session, asset_id, names)
    await session.flush()
    return await present_asset(session, found)


async def delete_asset(
    session: AsyncSession, store: ObjectStore, asset_id: uuid.UUID
) -> None:
    """删除指定素材元信息并在事务提交后清理其对象存储内容。

    Args: session, store, asset_id。
    """
    found = await crud.get(session, asset_id)
    if found is None:
        return
    kind = found.kind
    prefix = keys.owned_prefix(kind, asset_id)
    if kind == "model":
        await crud.asset_variant.remove_for_asset(session, asset_id)
        await crud.asset_effect.remove_for_asset(session, asset_id)
    await crud.remove(session, asset_id)
    after_commit(session, lambda: _cleanup_prefix(store, prefix, asset_id))


async def _cleanup_prefix(
    store: ObjectStore, prefix: str, asset_id: uuid.UUID
) -> None:
    """在素材删除提交后清理对应对象存储前缀，失败仅记录告警。

    Args: store, prefix, asset_id。
    """
    try:
        await store.delete_prefix(prefix)
    except ObjectStoreError as error:
        _logger.warning(
            "asset_storage_cleanup_failed",
            "素材删除后清理对象存储失败",
            asset_id=str(asset_id),
            prefix=prefix,
            error=error,
        )


async def present_asset(session: AsyncSession, row: Asset) -> AssetOut:
    """补齐单条素材的关联信息并构造响应模型。

    Args: session, row。
    """
    if row.kind != "model":
        return _present(row)
    rows = await crud.asset_variant.list_for_asset(session, row.id)
    effect_count = await crud.asset_effect.count_for_asset(session, row.id)
    return _present(row, rows, effect_count=effect_count)


def _present(
    row: Asset,
    variant_rows: list[AssetModelVariant] | None = None,
    *,
    effect_count: int = 0,
) -> AssetOut:
    """将素材记录及其关联信息转换为响应模型。

    Args: row, variant_rows, effect_count。
    """
    return AssetOut(
        id=row.id,
        ref=asset_ref(row.id),
        kind=row.kind,
        name=row.name,
        content_type=row.content_type,
        size_bytes=row.size_bytes,
        checksum=row.checksum,
        created_at=row.created_at,
        created_by=row.created_by,
        variants=(
            _present_variants(variant_rows or []) if row.kind == "model" else []
        ),
        effect_count=effect_count if row.kind == "model" else 0,
    )


def _present_variants(rows: list[AssetModelVariant]) -> list[AssetVariantOut]:
    """按目录顺序构造模型压缩档响应列表。

    Args: rows。
    """
    by_name = {row.variant: row for row in rows}
    found: list[AssetVariantOut] = []
    for name in variant_catalog.derived():
        spec = variant_catalog.spec_of(name)
        if spec is None:  # pragma: no cover - 目录自洽，取不到即代码错
            continue
        row = by_name.get(name)
        found.append(
            AssetVariantOut(
                variant=name,
                label=spec.label,
                hint=spec.hint,
                status=row.status if row is not None else "pending",
                size_bytes=row.size_bytes if row is not None else None,
                checksum=row.checksum if row is not None else None,
                error=row.error if row is not None else "",
            )
        )
    return found
