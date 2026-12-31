"""模型特效 API 集成测试：上传、列表、更新、删除、非模型拒绝与删模型清理。"""

import json
import uuid
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from integration.asset_fixtures import PNG
from integration.test_assets_api import (
    ASSETS_URL,
    data_of,
    make_asset,
    presign,
    upload,
)
from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from platform_server.apps.assets import crud, keys
from platform_server.apps.assets.services.builtin_plugins import (
    seed_builtin_effect_plugins,
)

pytestmark = pytest.mark.requires_postgres


def _effect_body(name: str = "AHU-01 特效") -> dict[str, object]:
    """构造测试用模型特效请求载荷。

    Args: name。
    """
    return {
        "name": name,
        "description": "流体与热力学特效包",
        "definition": {
            "schemaVersion": 1,
            "name": name,
            "variables": [
                {
                    "key": "fanFrequency",
                    "label": "送风机频率",
                    "unit": "Hz",
                    "kind": "number",
                    "defaultValue": 45,
                    "min": 0,
                    "max": 60,
                }
            ],
            "themes": [
                {"key": "cyber", "label": "赛博工业蓝", "swatch": "#00d2ff"}
            ],
            "xray": {"shellNodeNames": ["Cabinet_Housing"]},
            "layers": [
                {
                    "key": "airflow",
                    "label": "3D 流体风道",
                    "kind": "airflow",
                    "defaultEnabled": True,
                }
            ],
            "cameraPresets": [
                {
                    "key": "hero",
                    "label": "全景",
                    "position": [0.0, 4.8, 12.6],
                    "target": [0.0, 2.2, 0.0],
                    "fov": 42.0,
                }
            ],
        },
    }


async def test_model_effect_create_get_and_storage(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证模型特效的创建、列表、详情读取及持久化内容。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store, name="空调1.glb")
    asset_id = uuid.UUID(asset["id"])

    listed_empty = await app_client.get(f"{ASSETS_URL}/{asset_id}/effects")
    assert listed_empty.status_code == 200
    assert data_of(listed_empty) == []

    created = await app_client.post(
        f"{ASSETS_URL}/{asset_id}/effects", json=_effect_body()
    )
    assert created.status_code == 201
    effect = data_of(created)
    effect_id = uuid.UUID(effect["id"])
    assert effect["asset_id"] == str(asset_id)
    assert effect["name"] == "AHU-01 特效"
    assert effect["manifest"]["has_xray"] is True
    assert effect["manifest"]["variables"][0]["key"] == "fanFrequency"

    obj_key = keys.model_effect_key(asset_id, effect_id)
    stored = json.loads((await object_store.get_bytes(obj_key)).decode("utf-8"))
    assert stored["schemaVersion"] == 1
    assert stored["variables"][0]["defaultValue"] == 45

    fetched = await app_client.get(
        f"{ASSETS_URL}/{asset_id}/effects/{effect_id}"
    )
    assert fetched.status_code == 200
    assert data_of(fetched)["checksum"] == effect["checksum"]


async def test_model_effect_patch_and_idempotent_delete(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证模型特效更新及幂等删除行为。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store, name="空调1b.glb")
    asset_id = uuid.UUID(asset["id"])
    effect = data_of(
        await app_client.post(
            f"{ASSETS_URL}/{asset_id}/effects", json=_effect_body()
        )
    )
    effect_id = uuid.UUID(effect["id"])
    obj_key = keys.model_effect_key(asset_id, effect_id)

    updated_body = _effect_body("AHU-01 特效 v2")
    patched = await app_client.patch(
        f"{ASSETS_URL}/{asset_id}/effects/{effect_id}",
        json={
            "name": "AHU-01 特效 v2",
            "definition": updated_body["definition"],
        },
    )
    assert patched.status_code == 200
    updated = data_of(patched)
    assert updated["name"] == "AHU-01 特效 v2"
    assert updated["checksum"] != effect["checksum"]

    removed = await app_client.delete(
        f"{ASSETS_URL}/{asset_id}/effects/{effect_id}"
    )
    assert removed.status_code == 204
    assert await object_store.stat(obj_key) is None

    removed_again = await app_client.delete(
        f"{ASSETS_URL}/{asset_id}/effects/{effect_id}"
    )
    assert removed_again.status_code == 204

    missing = await app_client.get(
        f"{ASSETS_URL}/{asset_id}/effects/{effect_id}"
    )
    assert missing.status_code == 404
    assert missing.json()["code"] == 41508


async def test_non_model_asset_rejects_model_effects(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证非模型资产创建特效时被拒绝。

    Args: app_client, object_store。
    """
    ticket = data_of(
        await presign(
            app_client,
            kind="image",
            content_type="image/png",
            size_bytes=len(PNG),
        )
    )
    image_id = uuid.UUID(ticket["asset_id"])
    await upload(
        object_store,
        keys.staging_key("image", image_id),
        content_type="image/png",
    )
    done = await app_client.post(
        f"{ASSETS_URL}/{image_id}:finalize", json={"name": "logo.png"}
    )
    assert done.status_code == 200
    response = await app_client.post(
        f"{ASSETS_URL}/{image_id}/effects", json=_effect_body()
    )
    assert response.status_code == 400
    assert response.json()["code"] == 41509


async def test_deleting_model_cleans_up_effects_rows_and_bytes(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证删除模型资产时同步清理关联特效数据。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store, name="空调1.glb")
    asset_id = uuid.UUID(asset["id"])
    created = await app_client.post(
        f"{ASSETS_URL}/{asset_id}/effects", json=_effect_body()
    )
    effect_id = uuid.UUID(data_of(created)["id"])
    obj_key = keys.model_effect_key(asset_id, effect_id)
    assert await object_store.stat(obj_key) is not None

    deleted = await app_client.delete(f"{ASSETS_URL}/{asset_id}")
    assert deleted.status_code == 204
    assert await object_store.stat(obj_key) is None


async def test_store_failure_returns_503_without_leaving_row(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证存储写入失败时返回 503 且不保留特效记录。

    Args: app_client, object_store, monkeypatch。
    """
    asset = await make_asset(app_client, object_store, name="空调1.glb")
    monkeypatch.setattr(
        object_store,
        "put_bytes",
        AsyncMock(side_effect=ObjectStoreError("storage down")),
    )
    response = await app_client.post(
        f"{ASSETS_URL}/{asset['id']}/effects", json=_effect_body()
    )
    assert response.status_code == 503
    assert response.json()["code"] == 51501
    listed = await app_client.get(f"{ASSETS_URL}/{asset['id']}/effects")
    assert data_of(listed) == []


async def test_missing_asset_and_effect_return_404_and_patch_metadata_only(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证缺失资源返回 404 及仅更新元信息时保持校验和不变。

    Args: app_client, object_store。
    """
    missing_id = uuid.uuid4()
    listed = await app_client.get(f"{ASSETS_URL}/{missing_id}/effects")
    assert listed.status_code == 404
    assert listed.json()["code"] == 41504

    created_missing = await app_client.post(
        f"{ASSETS_URL}/{missing_id}/effects", json=_effect_body()
    )
    assert created_missing.status_code == 404
    assert created_missing.json()["code"] == 41504

    asset = await make_asset(app_client, object_store, name="空调1c.glb")
    asset_id = uuid.UUID(asset["id"])
    patch_missing = await app_client.patch(
        f"{ASSETS_URL}/{asset_id}/effects/{missing_id}",
        json={"name": "新名字"},
    )
    assert patch_missing.status_code == 404
    assert patch_missing.json()["code"] == 41508

    created = data_of(
        await app_client.post(
            f"{ASSETS_URL}/{asset_id}/effects", json=_effect_body()
        )
    )
    effect_id = uuid.UUID(created["id"])
    patched = await app_client.patch(
        f"{ASSETS_URL}/{asset_id}/effects/{effect_id}",
        json={"name": "仅改元信息", "description": "更新说明"},
    )
    assert patched.status_code == 200
    updated = data_of(patched)
    assert updated["name"] == "仅改元信息"
    assert updated["description"] == "更新说明"
    assert updated["checksum"] == created["checksum"]


async def test_delete_store_failure_and_insert_failure_cleanup(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除存储失败返回 503 以及落库失败时清理对象。

    Args: app_client, object_store, monkeypatch。
    """
    asset = await make_asset(app_client, object_store, name="空调1d.glb")
    asset_id = uuid.UUID(asset["id"])
    effect = data_of(
        await app_client.post(
            f"{ASSETS_URL}/{asset_id}/effects", json=_effect_body()
        )
    )
    effect_id = uuid.UUID(effect["id"])
    obj_key = keys.model_effect_key(asset_id, effect_id)

    delete_mock = AsyncMock(
        side_effect=[ObjectStoreError("delete failed"), None]
    )
    monkeypatch.setattr(object_store, "delete", delete_mock)
    del_resp = await app_client.delete(
        f"{ASSETS_URL}/{asset_id}/effects/{effect_id}"
    )
    assert del_resp.status_code == 503
    assert del_resp.json()["code"] == 51501

    monkeypatch.setattr(
        crud.asset_effect,
        "insert",
        AsyncMock(side_effect=RuntimeError("db write failed")),
    )
    with pytest.raises(RuntimeError, match="db write failed"):
        await app_client.post(
            f"{ASSETS_URL}/{asset_id}/effects", json=_effect_body("清理测试")
        )
    assert delete_mock.call_count == 2
    assert await object_store.stat(obj_key) is not None


async def test_asset_list_and_read_report_effect_count_and_v2_xray(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    object_store: FakeObjectStore,
) -> None:
    """验证特效计数与 v2 透视。Args: app_client, db_session, object_store。"""
    await seed_builtin_effect_plugins(db_session)
    await db_session.commit()
    model_a = await make_asset(app_client, object_store, name="冷机A.glb")
    model_b = await make_asset(app_client, object_store, name="冷机B.glb")
    assert model_a["effect_count"] == 0

    ticket = data_of(
        await presign(
            app_client,
            kind="image",
            content_type="image/png",
            size_bytes=len(PNG),
        )
    )
    await upload(
        object_store,
        keys.staging_key("image", uuid.UUID(ticket["asset_id"])),
        content_type="image/png",
    )
    img_resp = await app_client.post(
        f"{ASSETS_URL}/{ticket['asset_id']}:finalize",
        json={"name": "封面.png"},
    )
    assert img_resp.status_code == 200
    assert data_of(img_resp)["effect_count"] == 0

    await app_client.post(
        f"{ASSETS_URL}/{model_a['id']}/effects", json=_effect_body("方案1")
    )
    v2_resp = await app_client.post(
        f"{ASSETS_URL}/{model_a['id']}/effects",
        json={
            "name": "v2 透视方案",
            "description": "含内置透视插件",
            "definition": {
                "schemaVersion": 2,
                "name": "v2 透视方案",
                "plugins": [
                    {
                        "key": "xray_slot",
                        "label": "外壳透视",
                        "pluginSlug": "builtin.material-theme-xray",
                        "pluginVersion": "1.0.0",
                        "defaultEnabled": True,
                        "config": {},
                    }
                ],
            },
        },
    )
    assert v2_resp.status_code == 201
    assert data_of(v2_resp)["manifest"]["has_xray"] is True

    read_a = data_of(await app_client.get(f"{ASSETS_URL}/{model_a['id']}"))
    assert read_a["effect_count"] == 2

    listed = data_of(await app_client.get(f"{ASSETS_URL}?kind=model"))
    counts = {item["id"]: item["effect_count"] for item in listed}
    assert counts[model_a["id"]] == 2
    assert counts[model_b["id"]] == 0

    renamed = data_of(
        await app_client.patch(
            f"{ASSETS_URL}/{model_a['id']}", json={"name": "冷机A-重命名.glb"}
        )
    )
    assert renamed["effect_count"] == 2
