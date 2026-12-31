"""特效插件引用反查与捕获封面上传的集成测试。"""

import base64
import uuid

import httpx
import pytest
from conftest import SignHeaders
from sqlalchemy.ext.asyncio import AsyncSession

from integration.asset_fixtures import PNG, WEBP
from integration.test_assets_api import ASSETS_URL, data_of, make_asset
from integration.test_effect_plugins_api import (
    PLUGINS_URL,
    _import_shader,
    _plugin_ref,
    _v2_effect_body,
)
from lib.testing import FakeObjectStore
from platform_server.apps.assets import keys
from platform_server.apps.assets.catalog import ASSET_VIEW
from platform_server.apps.assets.services.builtin_plugins import (
    builtin_plugin_id,
    seed_builtin_effect_plugins,
)

pytestmark = pytest.mark.requires_postgres


def _data_url(mime: str, raw: bytes) -> str:
    """将二进制内容编码为 data URL 字符串。Args: mime, raw。"""
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


async def test_effect_plugin_references_endpoint(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    sign: SignHeaders,
) -> None:
    """验证插件引用反查结果、缺失 404 与读权限访问控制。

    Args: app_client, object_store, sign。
    """
    missing = await app_client.get(f"{PLUGINS_URL}/{uuid.uuid4()}/references")
    assert (missing.status_code, missing.json()["code"]) == (404, 41514)

    slug = "custom.ref-list"
    imported = await _import_shader(
        app_client, slug=slug, version="1.0.0", should_auto_publish=True
    )
    plugin_id = imported["plugin"]["id"]

    empty_refs = await app_client.get(f"{PLUGINS_URL}/{plugin_id}/references")
    assert empty_refs.status_code == 200
    assert data_of(empty_refs) == []

    asset_b = await make_asset(app_client, object_store, name="B号冷机.glb")
    asset_a = await make_asset(app_client, object_store, name="A号泵房.glb")
    eff_b = data_of(
        await app_client.post(
            f"{ASSETS_URL}/{asset_b['id']}/effects",
            json=_v2_effect_body(
                [_plugin_ref("s1", slug, "1.0.0")], name="工况流线"
            ),
        )
    )["id"]
    eff_a = data_of(
        await app_client.post(
            f"{ASSETS_URL}/{asset_a['id']}/effects",
            json=_v2_effect_body(
                [_plugin_ref("s1", slug, "1.0.0")], name="主视角特效"
            ),
        )
    )["id"]

    refs_resp = await app_client.get(
        f"{PLUGINS_URL}/{plugin_id}/references", headers=sign([ASSET_VIEW])
    )
    assert refs_resp.status_code == 200
    assert data_of(refs_resp) == [
        {
            "asset_id": asset_a["id"],
            "asset_name": "A号泵房.glb",
            "effect_id": eff_a,
            "effect_name": "主视角特效",
        },
        {
            "asset_id": asset_b["id"],
            "asset_name": "B号冷机.glb",
            "effect_id": eff_b,
            "effect_name": "工况流线",
        },
    ]
    assert (
        await app_client.get(
            f"{PLUGINS_URL}/{plugin_id}/references", headers=sign([])
        )
    ).status_code == 403

    await app_client.delete(f"{ASSETS_URL}/{asset_a['id']}/effects/{eff_a}")
    await app_client.delete(f"{ASSETS_URL}/{asset_b['id']}/effects/{eff_b}")
    assert (
        data_of(await app_client.get(f"{PLUGINS_URL}/{plugin_id}/references"))
        == []
    )


async def test_effect_plugin_thumbnail_validation_and_replace(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    sign: SignHeaders,
) -> None:
    """验证封面上传的格式、魔数、权限、体积校验与旧文件替换。

    Args: app_client, object_store, sign。
    """
    missing = await app_client.post(
        f"{PLUGINS_URL}/{uuid.uuid4()}:thumbnail",
        json={"data_url": _data_url("image/png", PNG)},
    )
    assert (missing.status_code, missing.json()["code"]) == (404, 41514)

    draft = await _import_shader(
        app_client, slug="custom.cover-validate", version="1.0.0"
    )
    plugin_id = draft["plugin"]["id"]
    pid = uuid.UUID(plugin_id)

    assert (
        await app_client.post(
            f"{PLUGINS_URL}/{plugin_id}:thumbnail",
            json={"data_url": _data_url("image/png", PNG)},
            headers=sign([ASSET_VIEW]),
        )
    ).status_code == 403

    short_resp = await app_client.post(
        f"{PLUGINS_URL}/{plugin_id}:thumbnail",
        json={"data_url": "https://example.com/cover.png"},
    )
    assert (short_resp.status_code, short_resp.json()["code"]) == (400, 40001)

    oversized_png = PNG + b"\x00" * (700 * 1024 + 1 - len(PNG))
    for bad_url in (
        "https://example.com/very-long-cover-image-url.png",
        _data_url("image/jpeg", b"\xff\xd8\xff\xe0" + b"\x00" * 32),
        "data:image/png;base64,!!!invalid-base64!!!",
        _data_url("image/png", b"not-a-real-png-header"),
        _data_url("image/webp", b"RIFF1234NOTWEBP"),
        _data_url("image/png", oversized_png),
    ):
        bad_resp = await app_client.post(
            f"{PLUGINS_URL}/{plugin_id}:thumbnail",
            json={"data_url": bad_url},
        )
        assert (bad_resp.status_code, bad_resp.json()["code"]) == (400, 41510)

    png_resp = await app_client.post(
        f"{PLUGINS_URL}/{plugin_id}:thumbnail",
        json={"data_url": _data_url("image/png", PNG)},
    )
    png_key = keys.effect_plugin_thumbnail_key(pid, "png")
    assert data_of(png_resp)["thumbnail_url"] == f"/oss/{png_key}"
    assert await object_store.stat(png_key) is not None

    webp_resp = await app_client.post(
        f"{PLUGINS_URL}/{plugin_id}:thumbnail",
        json={"data_url": _data_url("image/webp", WEBP)},
    )
    webp_key = keys.effect_plugin_thumbnail_key(pid, "webp")
    assert data_of(webp_resp)["thumbnail_url"] == f"/oss/{webp_key}"
    assert await object_store.stat(webp_key) is not None
    assert await object_store.stat(png_key) is None


async def test_effect_plugin_captured_cover_preserved_across_import_and_seed(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    object_store: FakeObjectStore,
) -> None:
    """验证导入新版本或重复播种内置插件时保留已捕获封面。

    Args: app_client, db_session, object_store。
    """
    slug = "custom.cover-preserve"
    draft = await _import_shader(app_client, slug=slug, version="1.0.0")
    plugin_id = draft["plugin"]["id"]
    pid = uuid.UUID(plugin_id)

    await app_client.post(
        f"{PLUGINS_URL}/{plugin_id}:thumbnail",
        json={"data_url": _data_url("image/webp", WEBP)},
    )
    webp_key = keys.effect_plugin_thumbnail_key(pid, "webp")

    v11 = await _import_shader(
        app_client, slug=slug, version="1.1.0", thumbnail="thumb.png"
    )
    assert v11["plugin"]["thumbnail_url"] == f"/oss/{webp_key}"

    assert (
        await app_client.delete(f"{PLUGINS_URL}/{plugin_id}")
    ).status_code == 204
    assert await object_store.stat(webp_key) is None

    await seed_builtin_effect_plugins(db_session)
    await db_session.commit()
    airflow_id = builtin_plugin_id("builtin.airflow")
    builtin_cover = await app_client.post(
        f"{PLUGINS_URL}/{airflow_id}:thumbnail",
        json={"data_url": _data_url("image/webp", WEBP)},
    )
    builtin_key = keys.effect_plugin_thumbnail_key(airflow_id, "webp")
    assert data_of(builtin_cover)["thumbnail_url"] == f"/oss/{builtin_key}"

    await seed_builtin_effect_plugins(db_session)
    await db_session.commit()
    refetched = data_of(await app_client.get(f"{PLUGINS_URL}/{airflow_id}"))
    assert refetched["thumbnail_url"] == f"/oss/{builtin_key}"
