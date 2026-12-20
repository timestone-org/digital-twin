"""验证素材直传凭证签发的类型校验、体积上限、键前缀与异常处理契约。"""

import pytest

from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from platform_server.apps.assets import keys
from platform_server.apps.assets.errors import (
    AssetKindUnknown,
    AssetStoreUnavailable,
    AssetTooLarge,
    AssetTypeRejected,
)
from platform_server.apps.assets.kinds import spec_of
from platform_server.apps.assets.services import UploadRequest, presign_upload

GLB = "model/gltf-binary"  # 示例模型媒体类型


def request(
    *, kind: str = "model", content_type: str = GLB, size_bytes: int = 1024
) -> UploadRequest:
    """构造可通过校验的直传凭证申请。

    Args: kind, content_type, size_bytes。
    """
    return UploadRequest(
        kind=kind, content_type=content_type, size_bytes=size_bytes
    )


class BrokenStore(FakeObjectStore):
    """签不出凭证的存储。"""

    async def presign_post(self, *_a: object, **_kw: object) -> object:
        """模拟预签名失败并抛出存储异常。

        Args: _a, _kw。
        """
        raise ObjectStoreError("签不出来")


async def test_an_unknown_kind_is_refused_before_anything_happens() -> None:
    """验证未知素材类型在签发前即被拒绝。"""
    store = FakeObjectStore()
    with pytest.raises(AssetKindUnknown):
        await presign_upload(store, request(kind="video"))
    assert store.presigned == []


async def test_a_type_outside_the_whitelist_is_refused() -> None:
    """验证不在白名单内的媒体类型被拒绝。"""
    store = FakeObjectStore()
    with pytest.raises(AssetTypeRejected):
        await presign_upload(store, request(content_type="text/html"))
    assert store.presigned == []


async def test_an_oversized_declaration_is_refused_before_uploading() -> None:
    """验证声明体积超限的请求在签发前被拒绝。"""
    store = FakeObjectStore()
    with pytest.raises(AssetTooLarge):
        await presign_upload(store, request(size_bytes=2_147_483_649))
    assert store.presigned == []


async def test_a_sub_megabyte_limit_is_named_in_kilobytes() -> None:
    """验证小于 1 MB 的体积上限按 KB 文案提示。"""
    store = FakeObjectStore()
    with pytest.raises(AssetTooLarge) as raised:
        await presign_upload(
            store,
            request(kind="icon", content_type="image/png", size_bytes=655_360),
        )
    assert "图标最大 512 KB" in str(raised.value)


async def test_a_gigabyte_limit_is_named_in_gigabytes() -> None:
    """验证 GB 级体积上限按 GB 文案提示。"""
    store = FakeObjectStore()
    with pytest.raises(AssetTooLarge) as raised:
        await presign_upload(store, request(size_bytes=2_147_483_649))
    assert "最大 2 GB" in str(raised.value)


@pytest.mark.parametrize(
    "size_bytes",
    [268_435_457, 1_073_741_824, 2_147_483_648],
    ids=["above-256-mib", "one-gib", "two-gib"],
)
async def test_large_models_receive_a_two_gib_upload_policy(
    size_bytes: int,
) -> None:
    """验证大体积模型获得的上传策略上限为 2 GiB。

    Args: size_bytes。
    """
    store = FakeObjectStore()
    await presign_upload(store, request(size_bytes=size_bytes))
    assert store.presigned[0].fields["x-fake-max"] == "2147483648"


async def test_the_ticket_points_at_the_staging_key_for_that_kind() -> None:
    """验证签发凭证指向对应素材类型的暂存对象键。"""
    store = FakeObjectStore()
    ticket = await presign_upload(store, request())
    assert store.presigned[0].key == keys.staging_key("model", ticket.asset_id)


async def test_the_ticket_never_points_at_a_public_prefix() -> None:
    """验证签发凭证不会指向公开可读前缀。"""
    store = FakeObjectStore()
    await presign_upload(store, request())
    assert keys.is_public(store.presigned[0].key) is False


async def test_the_size_ceiling_signed_in_is_the_kinds_own() -> None:
    """验证签入凭证的体积上限与素材类型规格一致。"""
    spec = spec_of("icon")
    assert spec is not None
    store = FakeObjectStore()
    await presign_upload(
        store, request(kind="icon", content_type="image/png", size_bytes=100)
    )
    assert store.presigned[0].fields["x-fake-max"] == str(spec.max_bytes)


async def test_two_requests_get_two_ids() -> None:
    """验证两次凭证申请分配不同的素材 ID。"""
    store = FakeObjectStore()
    first = await presign_upload(store, request())
    second = await presign_upload(store, request())
    assert first.asset_id != second.asset_id


async def test_an_unreachable_store_is_reported_as_unavailable() -> None:
    """验证对象存储不可达时抛出服务不可用异常。"""
    with pytest.raises(AssetStoreUnavailable):
        await presign_upload(BrokenStore(), request())
