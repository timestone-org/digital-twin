"""内置素材经对象存储发布后登记，可由正常读取路径解析。"""

import uuid
from pathlib import Path

import pytest
from conftest import AppContext
from sqlalchemy import update

from integration.asset_fixtures import (
    PNG,
    glb_bytes,
    seed_manifest_record,
    write_seed_pack,
)
from platform_server.apps.assets import keys
from platform_server.apps.assets.models import Asset
from platform_server.apps.assets.services.builtin_assets import (
    BuiltinAssetConflict,
    seed_builtin_assets,
)

pytestmark = pytest.mark.requires_postgres

MODEL_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000010011")  # 测试模型标识
IMAGE_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000010012")  # 测试图片标识
REVISION_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000010013")  # 修订标识
MODEL = glb_bytes("内置模型")  # 内置测试模型字节
MODEL_MIME = "model/gltf-binary"  # 模型媒体类型
PUBLIC_MODEL = f"/api/v1/platform/public-assets/{MODEL_ID}"  # 公开模型路径


@pytest.fixture
def seed_pack(tmp_path: Path) -> Path:
    """构建测试用内置素材种子包目录。

    Args: tmp_path。
    """
    write_seed_pack(
        tmp_path,
        [
            seed_manifest_record(
                MODEL_ID, "demo.glb", MODEL, "model", MODEL_MIME
            ),
            seed_manifest_record(
                IMAGE_ID, "demo.png", PNG, "image", "image/png"
            ),
        ],
        {"demo.glb": MODEL, "demo.png": PNG},
    )
    return tmp_path


async def test_seeded_assets_are_readable_through_the_asset_library(
    app_context: AppContext, seed_pack: Path
) -> None:
    """验证内置素材发布登记后可通过素材库与公开路径读取。

    Args: app_context, seed_pack。
    """
    store = app_context.object_store

    assert (
        await seed_builtin_assets(app_context.sessions, store, seed_pack) == 2
    )

    response = await app_context.client.get(
        f"/api/v1/platform/assets/{IMAGE_ID}"
    )
    assert response.status_code == 200
    assert response.json()["data"]["ref"] == f"asset:{IMAGE_ID}"
    assert await store.get_bytes(keys.image_key(IMAGE_ID)) == PNG
    response = await app_context.client.get(f"{PUBLIC_MODEL}/high")
    assert response.status_code == 307
    assert response.headers["location"].endswith(keys.model_key(MODEL_ID))
    assert await store.get_bytes(keys.model_key(MODEL_ID)) == MODEL


async def test_running_seed_again_preserves_model_replacement(
    app_context: AppContext, seed_pack: Path
) -> None:
    """验证重复执行初始化不会覆盖已替换或更名的模型。

    Args: app_context, seed_pack。
    """
    store = app_context.object_store
    await seed_builtin_assets(app_context.sessions, store, seed_pack)
    replacement = glb_bytes("已替换模型")
    revision_key = keys.revision_key(MODEL_ID, REVISION_ID)
    await store.put_bytes(revision_key, replacement, content_type=MODEL_MIME)
    stat = await store.stat(revision_key)
    assert stat is not None
    async with app_context.sessions.session() as session:
        await session.execute(
            update(Asset)
            .where(Asset.id == MODEL_ID)
            .values(
                name="已更名",
                checksum=stat.etag,
                size_bytes=stat.size_bytes,
                content_revision=REVISION_ID,
            )
        )

    assert (
        await seed_builtin_assets(app_context.sessions, store, seed_pack) == 0
    )

    response = await app_context.client.get(
        f"/api/v1/platform/assets/{MODEL_ID}"
    )
    assert response.json()["data"]["name"] == "已更名"
    response = await app_context.client.get(f"{PUBLIC_MODEL}/original")
    assert response.headers["location"].endswith(revision_key)
    assert await store.get_bytes(revision_key) == replacement


async def test_rerun_restores_missing_seed_bytes_and_preserves_the_name(
    app_context: AppContext, seed_pack: Path
) -> None:
    """验证重复初始化可恢复缺失原始对象并保留用户修改的名称。

    Args: app_context, seed_pack。
    """
    store = app_context.object_store
    await seed_builtin_assets(app_context.sessions, store, seed_pack)
    key = keys.image_key(IMAGE_ID)
    before = await store.stat(key)
    response = await app_context.client.patch(
        f"/api/v1/platform/assets/{IMAGE_ID}", json={"name": "已改名图片"}
    )
    assert response.status_code == 200
    await store.delete(key)

    added = await seed_builtin_assets(app_context.sessions, store, seed_pack)

    assert added == 0
    assert await store.stat(key) == before
    assert await store.get_bytes(key) == PNG
    response = await app_context.client.get(
        f"/api/v1/platform/assets/{IMAGE_ID}"
    )
    assert response.json()["data"]["name"] == "已改名图片"


@pytest.mark.parametrize(
    "changed_metadata",
    [
        {"created_by": "sample-user"},
        {"content_revision": REVISION_ID},
        {"content_upload_id": REVISION_ID},
        {"content_type": "model/gltf+json"},
        {"size_bytes": len(MODEL) + 1},
        {"checksum": "different-etag"},
    ],
    ids=["uploader", "revision", "upload-id", "type", "size", "checksum"],
)
async def test_rerun_refuses_unproven_or_replaced_missing_bytes(
    app_context: AppContext,
    seed_pack: Path,
    changed_metadata: dict[str, object],
) -> None:
    """验证缺失对象元信息不匹配时拒绝自动覆盖恢复。

    Args: app_context, seed_pack, changed_metadata。
    """
    store = app_context.object_store
    await seed_builtin_assets(app_context.sessions, store, seed_pack)
    key = keys.model_key(MODEL_ID)
    await store.delete(key)
    async with app_context.sessions.session() as session:
        await session.execute(
            update(Asset).where(Asset.id == MODEL_ID).values(**changed_metadata)
        )

    with pytest.raises(BuiltinAssetConflict, match="请还原对象存储备份"):
        await seed_builtin_assets(app_context.sessions, store, seed_pack)

    assert await store.stat(key) is None
    assert await store.stat(keys.revision_key(MODEL_ID, REVISION_ID)) is None


async def test_rerun_reports_inconsistent_existing_object_without_overwrite(
    app_context: AppContext, seed_pack: Path
) -> None:
    """验证既有对象元信息不一致时报错且不覆盖原内容。

    Args: app_context, seed_pack。
    """
    store = app_context.object_store
    await seed_builtin_assets(app_context.sessions, store, seed_pack)
    key = keys.image_key(IMAGE_ID)
    existing = PNG[:-1] + b"?"
    await store.put_bytes(key, existing, content_type="image/png")

    with pytest.raises(BuiltinAssetConflict, match="当前素材对象元信息不符"):
        await seed_builtin_assets(app_context.sessions, store, seed_pack)

    assert await store.get_bytes(key) == existing
