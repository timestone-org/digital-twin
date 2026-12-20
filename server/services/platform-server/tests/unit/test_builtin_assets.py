"""内置素材包校验与 MinIO 正式对象认领。"""

import uuid
from pathlib import Path

import pytest
from integration.asset_fixtures import (
    PNG,
    seed_manifest_record,
    write_seed_pack,
)

from lib.testing import FakeObjectStore
from platform_server.apps.assets import keys
from platform_server.apps.assets.models import Asset
from platform_server.apps.assets.services.builtin_assets import (
    BuiltinAsset,
    BuiltinAssetConflict,
    BuiltinAssetPackInvalid,
    _publish,
    _read_manifest,
    _read_payload,
    _verify_registered,
)

ASSET_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000010010")  # 测试素材 ID
IMAGE_NAME = "demo.png"  # 示例图片文件名
IMAGE_TYPE = "image/png"  # 示例图片媒体类型


def _manifest(payload: bytes = PNG) -> dict[str, object]:
    """构造测试用内置素材清单条目。

    Args: payload。
    """
    return seed_manifest_record(
        ASSET_ID, IMAGE_NAME, payload, "image", IMAGE_TYPE
    )


@pytest.mark.parametrize(
    "invalid_fields",
    [
        {"file": "../demo.png"},
        {"file": r"folder\demo.png"},
        {"kind": "unknown"},
        {"kind": "model"},
        {"size_bytes": 0},
        {"size_bytes": True},
        {"size_bytes": 16 * 1024 * 1024 + 1},
        {"sha256": "invalid"},
    ],
    ids=[
        "parent",
        "windows-path",
        "unknown-kind",
        "wrong-mime",
        "empty-file",
        "boolean-size",
        "oversized",
        "invalid-hash",
    ],
)
def test_invalid_manifest_is_rejected(
    tmp_path: Path, invalid_fields: dict[str, object]
) -> None:
    """验证字段非法的内置素材清单被拒绝。

    Args: tmp_path, invalid_fields。
    """
    write_seed_pack(tmp_path, [{**_manifest(), **invalid_fields}], {})

    with pytest.raises(BuiltinAssetPackInvalid, match="清单缺失或无效"):
        _read_manifest(tmp_path)


def test_manifest_must_exist(tmp_path: Path) -> None:
    """验证缺少清单文件时拒绝读取内置素材包。

    Args: tmp_path。
    """
    with pytest.raises(BuiltinAssetPackInvalid, match="清单缺失或无效"):
        _read_manifest(tmp_path)


def test_manifest_rejects_duplicate_ids(tmp_path: Path) -> None:
    """验证清单中出现重复素材 ID 时被拒绝。

    Args: tmp_path。
    """
    write_seed_pack(tmp_path, [_manifest(), _manifest()], {})

    with pytest.raises(BuiltinAssetPackInvalid, match="重复 ID"):
        _read_manifest(tmp_path)


@pytest.mark.parametrize(
    ("files", "declared_payload", "error"),
    [
        ({}, PNG, "无法读取"),
        ({IMAGE_NAME: PNG[:-1]}, PNG, "大小不符"),
        ({IMAGE_NAME: PNG[:-1] + b"?"}, PNG, "摘要不符"),
        ({IMAGE_NAME: b"<not-png/>"}, b"<not-png/>", "格式不符"),
    ],
    ids=["missing-member", "size", "sha256", "format"],
)
def test_pack_rejects_invalid_payload(
    tmp_path: Path,
    files: dict[str, bytes],
    declared_payload: bytes,
    error: str,
) -> None:
    """验证缺失、大小不符、摘要不符或格式非法的载荷被拒绝。

    Args: tmp_path, files, declared_payload, error。
    """
    manifest = _manifest(declared_payload)
    archive = write_seed_pack(tmp_path, [manifest], files)

    with pytest.raises(BuiltinAssetPackInvalid, match=error):
        _read_payload(archive, BuiltinAsset.model_validate(manifest))


async def test_publication_resumes_from_an_already_uploaded_object() -> None:
    """验证目标对象已存在且校验一致时直接复用而不重复上传。"""
    store = FakeObjectStore()
    key = keys.image_key(ASSET_ID)
    await store.put_bytes(key, PNG, content_type=IMAGE_TYPE)
    stat = await store.stat(key)
    assert stat is not None

    write = await _publish(store, BuiltinAsset.model_validate(_manifest()), PNG)

    assert (write.asset_id, write.checksum) == (ASSET_ID, stat.etag)
    assert await store.stat(key) == stat


@pytest.mark.parametrize(
    ("existing", "mime", "error"),
    [
        (PNG, "image/jpeg", "元信息不符"),
        (PNG[:-1], IMAGE_TYPE, "元信息不符"),
        (PNG[:-1] + b"?", IMAGE_TYPE, "内容不符"),
    ],
    ids=["mime", "size", "bytes"],
)
async def test_publication_does_not_replace_a_conflicting_object(
    existing: bytes, mime: str, error: str
) -> None:
    """验证目标对象与清单冲突时拒绝覆盖并抛出冲突异常。

    Args: existing, mime, error。
    """
    store = FakeObjectStore()
    key = keys.image_key(ASSET_ID)
    await store.put_bytes(key, existing, content_type=mime)

    with pytest.raises(BuiltinAssetConflict, match=error):
        await _publish(store, BuiltinAsset.model_validate(_manifest()), PNG)

    assert store.objects[key] == (existing, mime)


async def test_seed_rejects_a_catalog_id_registered_for_another_kind(
    tmp_path: Path,
) -> None:
    """验证目录 ID 已被其他素材类型占用时拒绝认领。

    Args: tmp_path。
    """
    asset = BuiltinAsset.model_validate(_manifest())
    current = Asset(id=ASSET_ID, kind="icon")
    with pytest.raises(BuiltinAssetConflict, match="已登记为其他类型"):
        await _verify_registered(FakeObjectStore(), asset, current, tmp_path)
