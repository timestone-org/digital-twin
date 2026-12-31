"""重新上传保留素材身份，失败与旧压缩任务不能改变当前内容。"""

import asyncio
import uuid
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from integration.asset_fixtures import PNG, glb_bytes
from integration.test_assets_api import (
    ASSETS_URL,
    BYTES,
    GLB,
    data_of,
    make_asset,
)
from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from platform_server.apps.assets import keys
from platform_server.apps.assets.crud import asset_variant
from platform_server.apps.assets.crud.asset import lock_revision, model_content
from platform_server.apps.assets.crud.asset_variant import VariantResult

pytestmark = pytest.mark.requires_postgres
NEW_BYTES = glb_bytes("fixture 1")  # 替换用新模型字节


@pytest.mark.parametrize(
    "size_bytes",
    [268_435_457, 1_073_741_824, 2_147_483_648],
    ids=["above-256-mib", "one-gib", "two-gib"],
)
async def test_large_replacements_receive_a_two_gib_upload_policy(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    size_bytes: int,
) -> None:
    """验证大文件替换请求获得 2 GiB 上传上限策略。

    Args: app_client, object_store, size_bytes。
    """
    old = await make_asset(app_client, object_store)
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:presign-replacement",
        json={
            "kind": "model",
            "content_type": GLB,
            "size_bytes": size_bytes,
        },
    )
    assert response.status_code == 201
    assert data_of(response)["fields"]["x-fake-max"] == "2147483648"


async def test_oversized_replacement_preserves_the_current_model(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证超出大小上限的替换请求被拒绝且保留原模型。

    Args: app_client, object_store。
    """
    old = await make_asset(app_client, object_store)
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:presign-replacement",
        json={
            "kind": "model",
            "content_type": GLB,
            "size_bytes": 2_147_483_649,
        },
    )
    assert response.status_code == 400
    assert response.json()["code"] == 41503
    assert data_of(await app_client.get(f"{ASSETS_URL}/{old['id']}")) == old


async def prepare(
    client: httpx.AsyncClient, store: FakeObjectStore, asset_id: str
) -> str:
    """申请替换上传凭证并写入新模型字节。

    Args: client, store, asset_id。
    """
    response = await client.post(
        f"{ASSETS_URL}/{asset_id}:presign-replacement",
        json={
            "kind": "model",
            "content_type": GLB,
            "size_bytes": len(NEW_BYTES),
        },
    )
    assert response.status_code == 201
    ticket = data_of(response)
    await store.put_bytes(ticket["fields"]["key"], NEW_BYTES, content_type=GLB)
    return str(ticket["asset_id"])


async def test_replacement_preserves_name_identity_and_existing_reference(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证替换模型后保留标识、名称和引用并切换公开解析内容。

    Args: app_client, object_store。
    """
    old = await make_asset(app_client, object_store, name="原文件.glb")
    upload_id = await prepare(app_client, object_store, old["id"])
    body = {"upload_id": upload_id, "expected_checksum": old["checksum"]}
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace", json=body
    )
    assert response.status_code == 200
    saved = data_of(response)
    for key in ("id", "name", "ref", "created_at", "created_by"):
        assert saved[key] == old[key]
    assert saved["checksum"] != old["checksum"]
    assert saved["size_bytes"] == len(NEW_BYTES)
    asset_id = uuid.UUID(old["id"])
    staging = keys.replacement_key(asset_id, uuid.UUID(upload_id))
    assert await object_store.stat(staging) is None
    assert await object_store.get_bytes(keys.model_key(asset_id)) == BYTES
    assert {v["status"] for v in saved["variants"]} == {"pending"}
    again = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace", json=body
    )
    assert data_of(again) == saved
    assert len(data_of(await app_client.get(ASSETS_URL))) == 1
    location = await app_client.get(
        f"/api/v1/platform/public-assets/{old['id']}/high"
    )
    assert location.status_code == 307
    assert location.headers["cache-control"] == "no-store"
    key = location.headers["location"].removeprefix("/oss/")
    assert key.startswith(f"models/{old['id']}/revisions/")
    assert key.endswith("/original")
    assert await object_store.get_bytes(key) == NEW_BYTES


async def test_cleanup_failure_keeps_the_replacement_committed(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证暂存清理失败不影响已提交的替换结果。

    Args: app_client, object_store, monkeypatch。
    """
    old = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, old["id"])
    staging = keys.replacement_key(uuid.UUID(old["id"]), uuid.UUID(upload_id))
    remove = AsyncMock(side_effect=ObjectStoreError("unavailable"))
    monkeypatch.setattr(object_store, "delete", remove)
    url = f"{ASSETS_URL}/{old['id']}:replace"
    body = {"upload_id": upload_id, "expected_checksum": old["checksum"]}

    saved = await app_client.post(url, json=body)
    assert saved.status_code == 200
    remove.assert_awaited_once_with(staging)
    assert await object_store.get_bytes(staging) == NEW_BYTES
    assert data_of(await app_client.post(url, json=body)) == data_of(saved)


async def test_upload_failure_leaves_the_original_model_usable(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证替换发布失败时返回 503 且原模型保持可用。

    Args: app_client, object_store, monkeypatch。
    """
    old = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, old["id"])
    monkeypatch.setattr(
        object_store,
        "copy",
        AsyncMock(side_effect=ObjectStoreError("unavailable")),
    )
    result = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": upload_id,
            "expected_checksum": old["checksum"],
        },
    )
    assert result.status_code == 503
    assert data_of(await app_client.get(f"{ASSETS_URL}/{old['id']}")) == old
    assert (
        await object_store.get_bytes(keys.model_key(uuid.UUID(old["id"])))
        == BYTES
    )


async def test_replacement_cannot_take_another_models_upload(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证替换操作不能使用其他模型的上传凭证。

    Args: app_client, object_store。
    """
    old = await make_asset(app_client, object_store)
    other = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, other["id"])
    result = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": upload_id,
            "expected_checksum": old["checksum"],
        },
    )
    assert result.status_code == 409
    assert data_of(await app_client.get(f"{ASSETS_URL}/{old['id']}")) == old


async def test_stale_confirmation_does_not_overwrite_new_content(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证过期校验和的替换确认被拒绝且不覆盖新内容。

    Args: app_client, object_store。
    """
    old = await make_asset(app_client, object_store)
    first = await prepare(app_client, object_store, old["id"])
    second = await prepare(app_client, object_store, old["id"])
    first_result = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": first,
            "expected_checksum": old["checksum"],
        },
    )
    assert first_result.status_code == 200
    result = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": second,
            "expected_checksum": old["checksum"],
        },
    )
    assert result.status_code == 409
    failed_stage = keys.replacement_key(uuid.UUID(old["id"]), uuid.UUID(second))
    assert await object_store.get_bytes(failed_stage) == NEW_BYTES
    assert data_of(
        await app_client.get(f"{ASSETS_URL}/{old['id']}")
    ) == data_of(first_result)


@pytest.mark.parametrize(
    "content_type", ["text/html", "application/javascript"]
)
async def test_replacement_rejects_unaccepted_content_types(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    content_type: str,
) -> None:
    """验证替换预签拒绝不在允许列表内的内容类型。

    Args: app_client, object_store, content_type。
    """
    old = await make_asset(app_client, object_store)
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:presign-replacement",
        json={
            "kind": "model",
            "content_type": content_type,
            "size_bytes": 10,
        },
    )
    assert response.status_code == 400


async def test_replacement_rejects_an_image_with_model_metadata(
    app_client: httpx.AsyncClient, object_store: FakeObjectStore
) -> None:
    """验证替换确认拒绝内容与模型类型不符的文件。

    Args: app_client, object_store。
    """
    old = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, old["id"])
    asset_id = uuid.UUID(old["id"])
    stage = keys.replacement_key(asset_id, uuid.UUID(upload_id))
    await object_store.put_bytes(stage, PNG, content_type=GLB)

    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={"upload_id": upload_id, "expected_checksum": old["checksum"]},
    )

    assert response.status_code == 400
    assert response.json()["code"] == 41502
    assert data_of(await app_client.get(f"{ASSETS_URL}/{old['id']}")) == old
    assert await object_store.list_prefix(f"models/{asset_id}/revisions/") == []


async def test_replacement_is_guarded_and_cannot_change_the_name(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证替换接口受权限保护且禁止同时修改名称。

    Args: app_client, object_store。
    """
    old = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, old["id"])
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": upload_id,
            "expected_checksum": old["checksum"],
            "name": "不允许.glb",
        },
    )
    assert response.status_code == 400
    app_client.headers.clear()
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": upload_id,
            "expected_checksum": old["checksum"],
        },
    )
    assert response.status_code in (401, 403)


async def test_public_model_resolution_rejects_unknown_variants_and_assets(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证公开模型解析支持原文件并拒绝未知档位。

    Args: app_client, object_store。
    """
    old = await make_asset(app_client, object_store)
    app_client.headers.clear()
    response = await app_client.get(
        f"/api/v1/platform/public-assets/{old['id']}/original"
    )
    assert response.status_code == 307
    assert response.headers["location"] == f"/oss/models/{old['id']}/original"
    response = await app_client.get(
        f"/api/v1/platform/public-assets/{old['id']}/secret"
    )
    assert response.status_code == 404


@pytest.mark.parametrize(
    ("should_change_content", "expected_status"),
    [(False, 200), (True, 409)],
    ids=["same-bytes", "changed-bytes"],
)
async def test_concurrent_confirmation_cannot_overwrite_a_published_version(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
    should_change_content: bool,
    expected_status: int,
) -> None:
    """验证并发替换确认不会覆盖已发布版本。

    Args: app_client, object_store, monkeypatch, should_change_content,
        expected_status。
    """
    old = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, old["id"])
    ready, resume = asyncio.Event(), asyncio.Event()
    copy = object_store.copy

    async def delayed_copy(
        source: str, target: str, *, expected_etag: str | None = None
    ) -> None:
        """延迟首次对象复制以制造并发确认时序。

        Args: source, target, expected_etag。
        """
        if not ready.is_set():
            ready.set()
            await resume.wait()
        await copy(source, target, expected_etag=expected_etag)

    monkeypatch.setattr(object_store, "copy", delayed_copy)
    latest = glb_bytes("fixture 2") if should_change_content else NEW_BYTES
    assert len(latest) == len(NEW_BYTES)
    body = {"upload_id": upload_id, "expected_checksum": old["checksum"]}
    first = asyncio.create_task(
        app_client.post(f"{ASSETS_URL}/{old['id']}:replace", json=body)
    )
    try:
        await asyncio.wait_for(ready.wait(), 10)
        await object_store.put_bytes(
            keys.replacement_key(uuid.UUID(old["id"]), uuid.UUID(upload_id)),
            latest,
            content_type=GLB,
        )
        second = await app_client.post(
            f"{ASSETS_URL}/{old['id']}:replace", json=body
        )
        assert second.status_code == 200
    finally:
        resume.set()
        obsolete = await first
    assert obsolete.status_code == expected_status
    if not should_change_content:
        assert data_of(obsolete) == data_of(second)
    await _assert_published_replacement(
        app_client, object_store, old["id"], latest, second
    )


async def _assert_published_replacement(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    asset_id: str,
    content: bytes,
    replacement: httpx.Response,
) -> None:
    """校验公开解析与资产详情均指向最新已发布替换内容。

    Args: app_client, object_store, asset_id, content, replacement。
    """
    resolved = await app_client.get(
        f"/api/v1/platform/public-assets/{asset_id}/original"
    )
    key = resolved.headers["location"].removeprefix("/oss/")
    assert await object_store.get_bytes(key) == content
    assert data_of(await app_client.get(f"{ASSETS_URL}/{asset_id}")) == data_of(
        replacement
    )


async def test_copied_content_must_match_validation_before_publishing(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发布前复制对象内容发生变化时拒绝提交。

    Args: app_client, object_store, monkeypatch。
    """
    old = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, old["id"])

    async def changed_copy(
        _source: str, target: str, *, expected_etag: str | None = None
    ) -> None:
        """在复制目标写入篡改后的模型字节。

        Args: _source, target, expected_etag。
        """
        assert expected_etag is not None
        await object_store.put_bytes(
            target, glb_bytes("fixture 3"), content_type=GLB
        )

    monkeypatch.setattr(object_store, "copy", changed_copy)
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": upload_id,
            "expected_checksum": old["checksum"],
        },
    )
    assert response.status_code == 409
    assert data_of(await app_client.get(f"{ASSETS_URL}/{old['id']}")) == old


async def test_a_missing_target_is_not_created_by_replacement(
    app_client: httpx.AsyncClient,
) -> None:
    """验证不存在的目标素材发起替换预签返回 404。

    Args: app_client。
    """
    response = await app_client.post(
        f"{ASSETS_URL}/{uuid.uuid4()}:presign-replacement",
        json={
            "kind": "model",
            "content_type": GLB,
            "size_bytes": 10,
        },
    )
    assert response.status_code == 404


async def test_presign_failure_does_not_change_the_existing_model(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预签失败返回 503 且不影响已有模型。

    Args: app_client, object_store, monkeypatch。
    """
    old = await make_asset(app_client, object_store)
    monkeypatch.setattr(
        object_store,
        "presign_post",
        AsyncMock(side_effect=ObjectStoreError("unavailable")),
    )
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:presign-replacement",
        json={
            "kind": "model",
            "content_type": GLB,
            "size_bytes": 10,
        },
    )
    assert response.status_code == 503
    assert data_of(await app_client.get(f"{ASSETS_URL}/{old['id']}")) == old


async def test_replacement_refuses_non_model_targets(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证非模型素材拒绝发起模型替换预签。

    Args: app_client, object_store。
    """
    ticket = data_of(
        await app_client.post(
            f"{ASSETS_URL}:presign-upload",
            json={
                "kind": "image",
                "content_type": "image/png",
                "size_bytes": 3,
            },
        )
    )
    await object_store.put_bytes(
        ticket["fields"]["key"], PNG, content_type="image/png"
    )
    await app_client.post(
        f"{ASSETS_URL}/{ticket['asset_id']}:finalize", json={"name": "图片.png"}
    )
    response = await app_client.post(
        f"{ASSETS_URL}/{ticket['asset_id']}:presign-replacement",
        json={
            "kind": "model",
            "content_type": GLB,
            "size_bytes": 10,
        },
    )
    assert response.status_code == 400


@pytest.mark.parametrize("kind", ["image", "icon"])
async def test_model_replacement_cannot_request_another_kind(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    kind: str,
) -> None:
    """验证模型替换预签拒绝变更素材类别。

    Args: app_client, object_store, kind。
    """
    old = await make_asset(app_client, object_store)
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:presign-replacement",
        json={
            "kind": kind,
            "content_type": GLB,
            "size_bytes": 10,
        },
    )
    assert response.status_code == 400


async def test_empty_replacement_is_not_published(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
) -> None:
    """验证空内容替换文件被拒绝且不发布。

    Args: app_client, object_store。
    """
    old = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, old["id"])
    await object_store.put_bytes(
        keys.replacement_key(uuid.UUID(old["id"]), uuid.UUID(upload_id)),
        b"",
        content_type=GLB,
    )
    response = await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": upload_id,
            "expected_checksum": old["checksum"],
        },
    )
    assert response.status_code == 409


async def test_ready_variant_resolves_with_the_current_content_revision(
    app_client: httpx.AsyncClient,
    object_store: FakeObjectStore,
    db_session: AsyncSession,
) -> None:
    """验证就绪档位按当前内容修订版本解析且缺失素材返回 404。

    Args: app_client, object_store, db_session。
    """
    old = await make_asset(app_client, object_store)
    upload_id = await prepare(app_client, object_store, old["id"])
    await app_client.post(
        f"{ASSETS_URL}/{old['id']}:replace",
        json={
            "upload_id": upload_id,
            "expected_checksum": old["checksum"],
        },
    )
    asset_id = uuid.UUID(old["id"])
    await asset_variant.mark_ready(
        db_session,
        asset_id,
        "high",
        VariantResult(size_bytes=5, checksum="derived"),
    )
    current = await model_content(db_session, asset_id, "high")
    assert current is not None
    assert current[0] is not None
    assert current[1]
    assert await lock_revision(db_session, asset_id, current[0])
    assert not await lock_revision(db_session, asset_id, None)
    resolved = await app_client.get(
        f"/api/v1/platform/public-assets/{asset_id}/high"
    )
    assert (
        resolved.headers["location"]
        == f"/oss/{keys.revision_key(asset_id, current[0], 'high')}"
    )
    missing = await app_client.get(
        f"/api/v1/platform/public-assets/{uuid.uuid4()}/original"
    )
    assert missing.status_code == 404
