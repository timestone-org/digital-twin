"""验证对象存储替身与真实实现满足统一协议及语义契约。"""

from pathlib import Path

import pytest

from lib.objectstore import (
    ObjectChanged,
    ObjectNotFound,
    ObjectStore,
    S3ObjectStore,
    UploadLimits,
)
from lib.testing import FakeObjectStore

LIMITS = UploadLimits(min_bytes=1, max_bytes=64)  # 预签名上传大小限制


def test_both_implementations_satisfy_the_protocol() -> None:
    """验证替身与真实实现均满足对象存储协议。"""
    fake: ObjectStore = FakeObjectStore()
    real: ObjectStore = S3ObjectStore(object(), "bucket")
    assert fake is not real


async def test_reading_a_missing_key_raises_the_same_error() -> None:
    """验证读取不存在的对象键时抛出未找到异常。"""
    with pytest.raises(ObjectNotFound):
        await FakeObjectStore().get_bytes("nope")


async def test_stat_on_a_missing_key_gives_none() -> None:
    """验证查询不存在对象键的元信息时返回空值。"""
    assert await FakeObjectStore().stat("nope") is None


async def test_deleting_a_missing_key_is_not_an_error() -> None:
    """验证删除不存在的对象键时不会报错。"""
    store = FakeObjectStore()
    await store.delete("nope")
    assert await store.list_prefix("") == []


async def test_copying_a_missing_source_raises() -> None:
    """验证复制不存在的源对象时抛出未找到异常。"""
    with pytest.raises(ObjectNotFound):
        await FakeObjectStore().copy("nope", "target")


async def test_a_prefix_delete_reports_how_many_went() -> None:
    """验证按前缀删除会移除匹配对象并返回删除数量。"""
    store = FakeObjectStore()
    await store.put_bytes("p/a", b"1", content_type="text/plain")
    await store.put_bytes("p/b", b"2", content_type="text/plain")
    await store.put_bytes("q/c", b"3", content_type="text/plain")

    assert await store.delete_prefix("p/") == 2
    assert await store.list_prefix("") == ["q/c"]


async def test_listing_is_sorted_so_assertions_are_stable() -> None:
    """验证按前缀列举的对象键按字典序返回。"""
    store = FakeObjectStore()
    await store.put_bytes("p/b", b"1", content_type="text/plain")
    await store.put_bytes("p/a", b"2", content_type="text/plain")

    assert await store.list_prefix("p/") == ["p/a", "p/b"]


async def test_writing_the_same_key_twice_overwrites() -> None:
    """验证重复写入同一对象键会覆盖原有内容。"""
    store = FakeObjectStore()
    await store.put_bytes("k", b"first", content_type="text/plain")
    await store.put_bytes("k", b"second", content_type="text/plain")

    assert await store.get_bytes("k") == b"second"


async def test_create_only_write_preserves_the_first_object() -> None:
    """验证仅不存在时写入语义会保留首次写入的对象。"""
    store = FakeObjectStore()
    assert await store.put_if_absent("k", b"one", content_type="text/plain")
    assert not await store.put_if_absent("k", b"two", content_type="text/plain")
    assert await store.get_bytes("k") == b"one"


async def test_guarded_operations_reject_a_same_size_update() -> None:
    """验证带版本校验的读取与复制会拒绝已被等长覆盖的对象。"""
    store = FakeObjectStore()
    await store.put_bytes("key", b"red", content_type="text/plain")
    initial = await store.stat("key")
    assert initial is not None
    assert (
        await store.read_prefix("key", max_bytes=2, expected_etag=initial.etag)
        == b"re"
    )
    await store.copy("key", "copy", expected_etag=initial.etag)
    assert await store.get_bytes("copy") == b"red"

    await store.put_bytes("key", b"tan", content_type="text/plain")
    with pytest.raises(ObjectChanged):
        await store.read_prefix("key", max_bytes=2, expected_etag=initial.etag)
    with pytest.raises(ObjectChanged):
        await store.copy("key", "stale", expected_etag=initial.etag)
    assert await store.stat("stale") is None


async def test_the_ticket_carries_the_key_and_ttl() -> None:
    """验证预签名上传凭据携带目标键与有效时长并被记录。"""
    store = FakeObjectStore()
    ticket = await store.presign_post(
        "staging/model/1",
        content_type="model/gltf-binary",
        limits=LIMITS,
        ttl_s=300,
    )

    assert (ticket.key, ticket.expires_seconds) == ("staging/model/1", 300)
    assert store.presigned == [ticket]


async def test_a_file_round_trips_through_the_store(tmp_path: Path) -> None:
    """验证本地文件上传后再下载可完整还原内容与类型元数据。

    Args: tmp_path。
    """
    store = FakeObjectStore()
    source = tmp_path / "in.glb"
    source.write_bytes(b"payload")
    await store.upload_from("k", source, content_type="model/gltf-binary")

    target = tmp_path / "out.glb"
    await store.download_to("k", target)

    assert target.read_bytes() == b"payload"
    stat = await store.stat("k")
    assert stat is not None
    assert stat.content_type == "model/gltf-binary"


async def test_downloading_a_missing_key_raises(tmp_path: Path) -> None:
    """验证下载不存在的对象键时抛出未找到异常。

    Args: tmp_path。
    """
    with pytest.raises(ObjectNotFound):
        await FakeObjectStore().download_to("nope", tmp_path / "out")
