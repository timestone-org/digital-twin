"""验证素材上传、确认落库、浏览搜索、改名、删除与分档状态契约。"""

import uuid
from typing import Any

import httpx
import pytest

from integration.asset_fixtures import (
    JPEG,
    PNG,
    SVG,
    WEBP,
    glb_bytes,
    gltf_bytes,
)
from lib.testing import FakeObjectStore
from platform_server.apps.assets import keys

pytestmark = pytest.mark.requires_postgres

ASSETS_URL = "/api/v1/platform/assets"  # 素材接口前缀
HTTP_CREATED = 201  # 创建成功状态码
HTTP_NO_CONTENT = 204  # 无内容状态码
HTTP_BAD_REQUEST = 400  # 参数错误状态码
HTTP_NOT_FOUND = 404  # 资源不存在状态码
HTTP_CONFLICT = 409  # 状态冲突状态码

GLB = "model/gltf-binary"  # 二进制模型媒体类型
BYTES = glb_bytes("fixture 0")  # 默认测试模型字节


def data_of(response: httpx.Response) -> Any:
    """提取响应信封中的数据字段。

    Args: response。
    """
    return response.json()["data"]


def code_of(response: httpx.Response) -> int:
    """提取响应信封中的业务状态码。

    Args: response。
    """
    return int(response.json()["code"])


async def presign(
    client: httpx.AsyncClient,
    *,
    kind: str = "model",
    content_type: str = GLB,
    size_bytes: int = 64,
) -> httpx.Response:
    """申请直传上传凭证。

    Args: client, kind, content_type, size_bytes。
    """
    return await client.post(
        f"{ASSETS_URL}:presign-upload",
        json={
            "kind": kind,
            "content_type": content_type,
            "size_bytes": size_bytes,
        },
    )


async def upload(
    store: FakeObjectStore, key: str, *, content_type: str = GLB
) -> None:
    """将测试字节写入对象存储暂存键。

    Args: store, key, content_type。
    """
    data = PNG if content_type == "image/png" else BYTES
    await store.put_bytes(key, data, content_type=content_type)


async def make_asset(
    client: httpx.AsyncClient, store: FakeObjectStore, *, name: str = "机组"
) -> dict[str, Any]:
    """执行预签、上传和确认流程并返回已登记素材。

    Args: client, store, name。
    """
    ticket = data_of(await presign(client))
    asset_id = ticket["asset_id"]
    await upload(store, keys.staging_key("model", _uuid(asset_id)))
    done = await client.post(
        f"{ASSETS_URL}/{asset_id}:finalize", json={"name": name}
    )
    return data_of(done)


def _uuid(text: str) -> uuid.UUID:
    """将字符串标识解析为 UUID 对象。

    Args: text。
    """
    return uuid.UUID(text)


async def test_the_ticket_is_created_without_writing_a_row(
    app_client: httpx.AsyncClient,
) -> None:
    """验证申请上传凭证不会提前创建素材记录。

    Args: app_client。
    """
    response = await presign(app_client)
    asset_id = data_of(response)["asset_id"]

    assert response.status_code == HTTP_CREATED
    missing = await app_client.get(f"{ASSETS_URL}/{asset_id}")
    assert missing.status_code == HTTP_NOT_FOUND


async def test_an_unknown_kind_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未知素材类别在申请凭证时被拒绝。

    Args: app_client。
    """
    response = await presign(app_client, kind="video")
    assert (response.status_code, code_of(response)) == (
        HTTP_BAD_REQUEST,
        41501,
    )


async def test_a_type_outside_the_whitelist_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证不在允许列表内的媒体类型被拒绝。

    Args: app_client。
    """
    response = await presign(app_client, content_type="text/html")
    assert (response.status_code, code_of(response)) == (
        HTTP_BAD_REQUEST,
        41502,
    )


async def test_finalizing_without_the_bytes_says_so(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未上传文件直接确认时返回冲突错误码。

    Args: app_client。
    """
    ticket = data_of(await presign(app_client))
    response = await app_client.post(
        f"{ASSETS_URL}/{ticket['asset_id']}:finalize", json={"name": "机组"}
    )

    assert (response.status_code, code_of(response)) == (HTTP_CONFLICT, 41505)


async def test_finalizing_publishes_bytes_and_preserves_the_upload_key(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证确认落库会发布对象并保留上传键。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)
    asset_id = _uuid(asset["id"])

    assert await object_store.get_bytes(keys.model_key(asset_id)) == BYTES
    assert (
        await object_store.get_bytes(keys.staging_key("model", asset_id))
        == BYTES
    )
    assert await object_store.stat(keys.upload_claim_key(asset_id)) is not None


async def test_finalize_rejects_an_image_with_model_metadata(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证确认阶段拒绝内容与模型类型不符的文件。

    Args: app_client, object_store。
    """
    ticket = data_of(await presign(app_client))
    asset_id = _uuid(ticket["asset_id"])
    stage = keys.staging_key("model", asset_id)
    await object_store.put_bytes(stage, PNG, content_type=GLB)

    response = await app_client.post(
        f"{ASSETS_URL}/{asset_id}:finalize", json={"name": "普通图像"}
    )

    assert (response.status_code, code_of(response)) == (
        HTTP_BAD_REQUEST,
        41502,
    )
    assert await object_store.stat(keys.model_key(asset_id)) is None
    assert (await app_client.get(f"{ASSETS_URL}/{asset_id}")).status_code == (
        HTTP_NOT_FOUND
    )


@pytest.mark.parametrize(
    ("kind", "mime", "data"),
    [
        ("image", "image/jpeg", JPEG),
        ("image", "image/webp", WEBP),
        ("image", "image/svg+xml", SVG),
        ("icon", "image/png", PNG),
        ("icon", "image/svg+xml", SVG),
        ("model", GLB, BYTES),
        ("model", "model/gltf+json", gltf_bytes("JSON")),
        ("model", "application/octet-stream", BYTES),
        ("model", "application/octet-stream", gltf_bytes("Browser fallback")),
        ("model", "model/gltf+json", gltf_bytes("A" * 20_000)),
    ],
)
async def test_finalize_preserves_supported_formats(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    kind: str,
    mime: str,
    data: bytes,
) -> None:
    """验证受支持的素材格式确认后保留媒体类型与内容。

    Args: app_client, object_store, kind, mime, data。
    """
    ticket = data_of(
        await presign(
            app_client, kind=kind, content_type=mime, size_bytes=len(data)
        )
    )
    asset_id = _uuid(ticket["asset_id"])
    await object_store.put_bytes(
        keys.staging_key(kind, asset_id), data, content_type=mime
    )
    response = await app_client.post(
        f"{ASSETS_URL}/{asset_id}:finalize", json={"name": "验收素材"}
    )

    assert response.status_code == 200
    assert data_of(response)["content_type"] == mime
    assert await object_store.get_bytes(keys.object_key(kind, asset_id)) == data


@pytest.mark.parametrize(
    ("kind", "mime", "data"),
    [
        ("image", "image/svg+xml", b'<?xml version="1.0"?><report/>'),
        ("image", "image/webp", WEBP[:-1]),
        ("image", "image/jpeg", PNG),
        ("model", GLB, BYTES[:-4]),
        ("model", "model/gltf+json", b'{"category":"inventory"}'),
    ],
)
async def test_rejected_content_stays_in_staging(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    kind: str,
    mime: str,
    data: bytes,
) -> None:
    """验证内容校验失败时文件保留在暂存区且不发布。

    Args: app_client, object_store, kind, mime, data。
    """
    ticket = data_of(
        await presign(
            app_client, kind=kind, content_type=mime, size_bytes=len(data)
        )
    )
    asset_id = _uuid(ticket["asset_id"])
    stage = keys.staging_key(kind, asset_id)
    await object_store.put_bytes(stage, data, content_type=mime)
    response = await app_client.post(
        f"{ASSETS_URL}/{asset_id}:finalize", json={"name": "验收素材"}
    )

    assert (response.status_code, code_of(response)) == (
        HTTP_BAD_REQUEST,
        41502,
    )
    assert await object_store.get_bytes(stage) == data
    assert await object_store.stat(keys.object_key(kind, asset_id)) is None


async def test_changed_upload_requires_a_fresh_confirmation(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证暂存对象在确认期间变更时要求重新确认。

    Args: app_client, object_store, monkeypatch。
    """
    asset_id = _uuid(data_of(await presign(app_client))["asset_id"])
    stage = keys.staging_key("model", asset_id)
    final = keys.model_key(asset_id)
    await upload(object_store, stage)
    newer = glb_bytes("fixture 1")
    assert len(newer) == len(BYTES)
    copy = object_store.copy

    async def refresh_upload(
        source: str, target: str, *, expected_etag: str | None = None
    ) -> None:
        """在复制前覆盖暂存对象以模拟并发重传。

        Args: source, target, expected_etag。
        """
        await object_store.put_bytes(stage, newer, content_type=GLB)
        await copy(source, target, expected_etag=expected_etag)

    with monkeypatch.context() as settings:
        settings.setattr(object_store, "copy", refresh_upload)
        rejected = await app_client.post(
            f"{ASSETS_URL}/{asset_id}:finalize", json={"name": "机组"}
        )
    assert (rejected.status_code, code_of(rejected)) == (HTTP_CONFLICT, 41505)
    assert await object_store.stat(final) is None
    accepted = await app_client.post(
        f"{ASSETS_URL}/{asset_id}:finalize", json={"name": "机组"}
    )
    assert accepted.status_code == 200
    assert await object_store.get_bytes(final) == newer


async def test_the_stored_size_comes_from_the_store_not_the_caller(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证落库体积以对象存储实际字节数为准。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)
    assert asset["size_bytes"] == len(BYTES)


async def test_the_reference_is_the_only_shape_that_lands(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证素材引用固定采用 asset 前缀标识格式。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)
    assert asset["ref"] == f"asset:{asset['id']}"


async def test_finalizing_twice_returns_the_same_asset(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证重复确认同一素材保持幂等并返回原记录。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)
    again = await app_client.post(
        f"{ASSETS_URL}/{asset['id']}:finalize", json={"name": "改个名"}
    )

    assert data_of(again) == asset


async def test_the_kind_comes_from_the_key_not_the_request(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证确认后的素材类别由预签上传位置决定。

    Args: app_client, object_store。
    """
    ticket = data_of(
        await presign(
            app_client, kind="icon", content_type="image/png", size_bytes=64
        )
    )
    asset_id = _uuid(ticket["asset_id"])
    await upload(
        object_store,
        keys.staging_key("icon", asset_id),
        content_type="image/png",
    )
    done = await app_client.post(
        f"{ASSETS_URL}/{ticket['asset_id']}:finalize", json={"name": "阀门"}
    )

    assert data_of(done)["kind"] == "icon"
    assert await object_store.stat(keys.icon_key(asset_id)) is not None


async def test_the_listing_filters_by_kind(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证素材列表支持按类别筛选。

    Args: app_client, object_store。
    """
    await make_asset(app_client, object_store, name="机组")

    models = data_of(await app_client.get(ASSETS_URL, params={"kind": "model"}))
    icons = data_of(await app_client.get(ASSETS_URL, params={"kind": "icon"}))

    assert [item["name"] for item in models] == ["机组"]
    assert icons == []


async def test_listing_an_unknown_kind_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证按未知类别查询素材列表被拒绝。

    Args: app_client。
    """
    response = await app_client.get(ASSETS_URL, params={"kind": "video"})
    assert (response.status_code, code_of(response)) == (
        HTTP_BAD_REQUEST,
        41501,
    )


async def test_the_kind_catalog_carries_the_limits(
    app_client: httpx.AsyncClient,
) -> None:
    """验证素材类别目录返回体积上限与支持类型。

    Args: app_client。
    """
    catalog = data_of(await app_client.get(f"{ASSETS_URL}/kinds"))
    model = next(item for item in catalog if item["kind"] == "model")

    assert model["max_bytes"] == 2_147_483_648
    assert GLB in model["content_types"]


async def test_deleting_takes_the_bytes_with_it(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证删除素材同时删除对象存储内容与记录。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)

    response = await app_client.delete(f"{ASSETS_URL}/{asset['id']}")

    assert response.status_code == HTTP_NO_CONTENT
    assert await object_store.list_prefix("models/") == []
    gone = await app_client.get(f"{ASSETS_URL}/{asset['id']}")
    assert gone.status_code == HTTP_NOT_FOUND


async def test_deleting_a_missing_asset_is_still_no_content(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除不存在的素材仍幂等返回 204。

    Args: app_client。
    """
    response = await app_client.delete(
        f"{ASSETS_URL}/0192f0aa-0000-7000-8000-0000000000ff"
    )
    assert response.status_code == HTTP_NO_CONTENT


async def test_renaming_changes_only_the_display_name(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证重命名素材仅更新显示名称而不改变引用与校验和。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store, name="机组")

    renamed = data_of(
        await app_client.patch(
            f"{ASSETS_URL}/{asset['id']}", json={"name": "一号机组"}
        )
    )

    assert renamed["name"] == "一号机组"
    assert renamed["ref"] == asset["ref"]
    assert renamed["checksum"] == asset["checksum"]
    key = keys.model_key(_uuid(asset["id"]))
    assert await object_store.stat(key) is not None


async def test_renaming_a_missing_asset_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重命名不存在的素材返回 404。

    Args: app_client。
    """
    response = await app_client.patch(
        f"{ASSETS_URL}/0192f0aa-0000-7000-8000-0000000000ff",
        json={"name": "谁"},
    )
    assert (response.status_code, code_of(response)) == (HTTP_NOT_FOUND, 41504)


async def test_an_empty_name_is_refused(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证全空白素材名称返回参数校验错误。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)

    response = await app_client.patch(
        f"{ASSETS_URL}/{asset['id']}", json={"name": "   "}
    )
    assert (response.status_code, code_of(response)) == (
        HTTP_BAD_REQUEST,
        40001,
    )


async def test_the_listing_filters_by_name_keyword(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证素材列表支持按名称关键字搜索。

    Args: app_client, object_store。
    """
    await make_asset(app_client, object_store, name="一号机组")
    await make_asset(app_client, object_store, name="二号泵")

    hits = data_of(await app_client.get(ASSETS_URL, params={"q": "机组"}))

    assert [item["name"] for item in hits] == ["一号机组"]


async def test_the_keyword_ignores_case(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证素材名称搜索忽略大小写。

    Args: app_client, object_store。
    """
    await make_asset(app_client, object_store, name="Pump.GLB")

    hits = data_of(await app_client.get(ASSETS_URL, params={"q": "glb"}))

    assert [item["name"] for item in hits] == ["Pump.GLB"]


async def test_like_wildcards_in_the_keyword_are_literal(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证搜索关键字中的通配符按字面值匹配。

    Args: app_client, object_store。
    """
    await make_asset(app_client, object_store, name="负荷 50% 工况")
    await make_asset(app_client, object_store, name="别的东西")

    hits = data_of(await app_client.get(ASSETS_URL, params={"q": "50%"}))

    assert [item["name"] for item in hits] == ["负荷 50% 工况"]


async def test_a_blank_keyword_means_no_filter(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证全空白搜索关键字等效于不筛选。

    Args: app_client, object_store。
    """
    await make_asset(app_client, object_store, name="机组")

    hits = data_of(await app_client.get(ASSETS_URL, params={"q": "  "}))

    assert [item["name"] for item in hits] == ["机组"]


def variants_of(asset: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """将素材分档列表按档位名称整理为字典。

    Args: asset。
    """
    return {item["variant"]: item for item in asset["variants"]}


async def test_a_model_gets_three_pending_variants_on_finalize(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证模型确认后初始化三个待处理且体积为空的分档记录。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)

    found = variants_of(asset)

    assert sorted(found) == ["high", "low", "medium"]
    assert {item["status"] for item in found.values()} == {"pending"}
    assert {item["size_bytes"] for item in found.values()} == {None}


async def test_the_variant_labels_come_from_the_server_catalog(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证模型分档显示标签与说明由服务端目录提供。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)

    found = variants_of(asset)

    assert found["high"]["label"] == "高画质"
    assert found["high"]["hint"] != ""


async def test_images_have_no_variants(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证图标素材不生成模型分档记录。

    Args: app_client, object_store。
    """
    ticket = data_of(
        await presign(
            app_client, kind="icon", content_type="image/png", size_bytes=64
        )
    )
    await upload(
        object_store,
        keys.staging_key("icon", _uuid(ticket["asset_id"])),
        content_type="image/png",
    )
    done = await app_client.post(
        f"{ASSETS_URL}/{ticket['asset_id']}:finalize", json={"name": "阀门"}
    )

    assert data_of(done)["variants"] == []


async def test_recompressing_a_model_puts_every_variant_back_to_pending(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证重新压缩模型会将各分档状态重置为待处理。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)

    again = await app_client.post(f"{ASSETS_URL}/{asset['id']}:recompress")

    found = variants_of(data_of(again))
    assert {item["status"] for item in found.values()} == {"pending"}
    assert {item["error"] for item in found.values()} == {""}


async def test_recompressing_a_non_model_is_refused(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证对非模型素材发起重新压缩返回错误码。

    Args: app_client, object_store。
    """
    ticket = data_of(
        await presign(
            app_client, kind="icon", content_type="image/png", size_bytes=64
        )
    )
    await upload(
        object_store,
        keys.staging_key("icon", _uuid(ticket["asset_id"])),
        content_type="image/png",
    )
    await app_client.post(
        f"{ASSETS_URL}/{ticket['asset_id']}:finalize", json={"name": "阀门"}
    )

    response = await app_client.post(
        f"{ASSETS_URL}/{ticket['asset_id']}:recompress"
    )

    assert (response.status_code, code_of(response)) == (
        HTTP_BAD_REQUEST,
        41506,
    )


async def test_recompressing_a_missing_asset_is_a_404(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重新压缩不存在的素材返回 404。

    Args: app_client。
    """
    response = await app_client.post(
        f"{ASSETS_URL}/0192f0aa-0000-7000-8000-0000000000ff:recompress"
    )
    assert (response.status_code, code_of(response)) == (HTTP_NOT_FOUND, 41504)


async def test_deleting_takes_the_variant_rows_with_it(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证删除素材时一并清除其关联分档状态。

    Args: app_client, object_store。
    """
    asset = await make_asset(app_client, object_store)

    await app_client.delete(f"{ASSETS_URL}/{asset['id']}")
    remade = await make_asset(app_client, object_store)

    assert {item["status"] for item in remade["variants"]} == {"pending"}
