"""把内置素材包发布到对象存储并登记到素材库，见 docker/README.md。"""

import asyncio
import uuid
from hashlib import md5, sha256
from pathlib import Path
from typing import Self
from zipfile import BadZipFile, ZipFile

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    model_validator,
)

from lib.objectstore import ObjectStore
from platform_server.apps.assets import keys
from platform_server.apps.assets.crud.asset import (
    AssetWrite,
    insert_if_absent,
    registered_assets,
)
from platform_server.apps.assets.kinds import spec_of
from platform_server.apps.assets.models import Asset
from platform_server.apps.assets.schemas.common import AssetName
from platform_server.apps.assets.services.replacement import Sessions
from platform_server.apps.assets.services.upload_content import (
    HEADER_BYTES,
    matches_content_format,
)


class BuiltinAssetConflict(RuntimeError):
    """内置素材与已登记的身份或正式对象不一致。"""


class BuiltinAssetPackInvalid(ValueError):
    """内置素材包缺失、损坏或不满足素材约束。"""


class BuiltinAsset(BaseModel):
    """内置素材清单中的已校验元信息。"""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: uuid.UUID
    name: AssetName
    kind: str
    content_type: str
    file: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._-]*$")
    size_bytes: int = Field(gt=0, strict=True)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")

    @model_validator(mode="after")
    def validate_asset(self) -> Self:
        """确认清单项满足素材类型、大小和 MIME 白名单。"""
        spec = spec_of(self.kind)
        if (
            spec is None
            or not spec.accepts(self.content_type)
            or self.size_bytes > spec.max_bytes
        ):
            raise ValueError("内置素材类型或大小不符合白名单")
        return self


_MANIFEST: TypeAdapter[list[BuiltinAsset]] = TypeAdapter(list[BuiltinAsset])
_BUILTIN_ACTOR: str = ""


def _read_manifest(directory: Path) -> list[BuiltinAsset]:
    """读取素材清单并拒绝重复 ID。Args: directory。"""
    try:
        manifest = _MANIFEST.validate_json(
            (directory / "manifest.json").read_bytes()
        )
    except (OSError, ValidationError) as error:
        raise BuiltinAssetPackInvalid("内置素材清单缺失或无效") from error
    if len({asset.id for asset in manifest}) != len(manifest):
        raise BuiltinAssetPackInvalid("内置素材清单包含重复 ID")
    return manifest


def _read_payload(archive_path: Path, asset: BuiltinAsset) -> bytes:
    """按 ZIP 成员名读取并校验内置字节。Args: archive_path, asset。"""
    try:
        with ZipFile(archive_path) as archive:
            member = archive.getinfo(asset.file)
            if member.file_size != asset.size_bytes:
                raise BuiltinAssetPackInvalid(f"内置素材大小不符：{asset.id}")
            payload = archive.read(member)
    except (BadZipFile, OSError, KeyError) as error:
        raise BuiltinAssetPackInvalid(
            f"无法读取内置素材：{asset.id}"
        ) from error
    if sha256(payload).hexdigest() != asset.sha256:
        raise BuiltinAssetPackInvalid(f"内置素材摘要不符：{asset.id}")
    if not matches_content_format(
        payload[:HEADER_BYTES],
        size_bytes=asset.size_bytes,
        content_type=asset.content_type,
    ):
        raise BuiltinAssetPackInvalid(f"内置素材格式不符：{asset.id}")
    return payload


async def _publish(
    store: ObjectStore, asset: BuiltinAsset, payload: bytes
) -> AssetWrite:
    """发布原件，或核对上次未登记的对象。Args: store, asset, payload。"""
    key = keys.object_key(asset.kind, asset.id)
    created = await store.put_if_absent(
        key, payload, content_type=asset.content_type
    )
    stat = await store.stat(key)
    if (
        stat is None
        or stat.size_bytes != asset.size_bytes
        or stat.content_type != asset.content_type
        or not stat.etag
    ):
        raise BuiltinAssetConflict(f"正式素材对象元信息不符：{asset.id}")
    if not created:
        existing = await store.read_prefix(
            key, max_bytes=stat.size_bytes, expected_etag=stat.etag
        )
        if existing != payload:
            raise BuiltinAssetConflict(f"正式素材对象内容不符：{asset.id}")
    return AssetWrite(
        asset_id=asset.id,
        kind=asset.kind,
        name=asset.name,
        content_type=stat.content_type,
        size_bytes=stat.size_bytes,
        checksum=stat.etag,
        created_by=_BUILTIN_ACTOR,
    )


async def _verify_registered(
    store: ObjectStore, asset: BuiltinAsset, current: Asset, archive_path: Path
) -> None:
    """核对已登记素材并恢复可证实的内置原件。

    Args: store, asset, current, archive_path。
    """
    if current.kind != asset.kind:
        raise BuiltinAssetConflict(f"素材 ID 已登记为其他类型：{asset.id}")
    key = (
        keys.revision_key(asset.id, current.content_revision)
        if asset.kind == "model"
        else keys.object_key(asset.kind, asset.id)
    )
    stat = await store.stat(key)
    if stat is None:
        await _restore_original(store, asset, current, archive_path)
    elif (
        stat.size_bytes != current.size_bytes
        or stat.content_type != current.content_type
        or stat.etag != current.checksum
    ):
        raise BuiltinAssetConflict(f"当前素材对象元信息不符：{asset.id}")


async def _restore_original(
    store: ObjectStore, asset: BuiltinAsset, current: Asset, archive_path: Path
) -> None:
    """从素材包恢复缺失的内置原件。

    Args: store, asset, current, archive_path。
    """
    message = f"当前素材对象无法恢复，请还原对象存储备份：{asset.id}"
    if (
        current.created_by != _BUILTIN_ACTOR
        or current.content_revision is not None
        or current.content_upload_id is not None
        or current.size_bytes != asset.size_bytes
        or current.content_type != asset.content_type
    ):
        raise BuiltinAssetConflict(message)
    payload = await asyncio.to_thread(_read_payload, archive_path, asset)
    # 单次 PUT 的 MinIO ETag 可用内容摘要核对，其他 ETag 需从备份恢复。
    digest = md5(payload, usedforsecurity=False).hexdigest()
    if current.checksum not in {asset.sha256, digest}:
        raise BuiltinAssetConflict(message)
    write = await _publish(store, asset, payload)
    if write.checksum != current.checksum:
        raise BuiltinAssetConflict(message)


async def seed_builtin_assets(
    sessions: Sessions, store: ObjectStore, directory: Path
) -> int:
    """补齐内置素材并返回补种数量。Args: sessions, store, directory。"""
    manifest = await asyncio.to_thread(_read_manifest, directory)
    async with sessions.session() as session:
        registered = await registered_assets(
            session, [asset.id for asset in manifest]
        )
    archive_path = directory / "assets.zip"
    writes: list[AssetWrite] = []
    for asset in manifest:
        current = registered.get(asset.id)
        if current is not None:
            await _verify_registered(store, asset, current, archive_path)
            continue
        payload = await asyncio.to_thread(_read_payload, archive_path, asset)
        writes.append(await _publish(store, asset, payload))
    if writes:
        async with sessions.session() as session:
            for write in writes:
                await insert_if_absent(session, write)
    return len(writes)
