"""验证模型产物读取、晋升、缓存淘汰及失败提示契约。"""

import pytest

from lib.testing import FakeObjectStore
from platform_server.apps.modeling.services import artifact_io
from platform_server.apps.modeling.services.artifact_store import (
    CONTENT_TYPE,
    ArtifactRejected,
    meta_of,
    model_key,
    run_key,
    seal,
)

RUN_ID = "0198f0c0-0000-7000-8000-000000000001"  # 测试运行标识
VERSION_ID = "0198f0c0-0000-7000-8000-000000000002"  # 测试模型版本标识
NODE_ID = "m"  # 测试节点标识


async def _stored() -> tuple[FakeObjectStore, dict[str, object]]:
    """构造含单份已封存产物的存储与元信息。"""
    store = FakeObjectStore()
    sealed = seal({"kind": "tree", "leaves": [1.0, 2.0]})
    key = run_key(RUN_ID, NODE_ID)
    await store.put_bytes(key, sealed.payload, content_type=CONTENT_TYPE)
    return store, meta_of(sealed, key)


async def test_a_stored_artifact_comes_back_as_the_same_object() -> None:
    """验证已存储产物读取后与原对象一致。"""
    store, meta = await _stored()
    assert await artifact_io.fetch(store, meta) == {
        "kind": "tree",
        "leaves": [1.0, 2.0],
    }


async def test_a_vanished_artifact_gives_a_reason_not_a_crash() -> None:
    """验证产物缺失时返回明确拒绝原因。"""
    store, meta = await _stored()
    await store.delete(run_key(RUN_ID, NODE_ID))
    with pytest.raises(ArtifactRejected, match="不在存储里"):
        await artifact_io.fetch(store, meta)


async def test_an_oversized_artifact_is_refused_before_unpickling() -> None:
    """验证超出体积上限的产物在反序列化前被拒绝。"""
    store = FakeObjectStore()
    key = run_key(RUN_ID, NODE_ID)
    payload = b"x" * (artifact_io.MAX_ARTIFACT_BYTES + 1)
    await store.put_bytes(key, payload, content_type=CONTENT_TYPE)
    with pytest.raises(ArtifactRejected, match="上限"):
        await artifact_io.fetch(
            store,
            {
                "object_key": key,
                "digest": "0" * 64,
                "format_version": 1,
                "runtime": {},
            },
        )


async def test_a_version_without_a_key_says_so() -> None:
    """验证缺少对象键元信息时返回明确拒绝原因。"""
    store, _ = await _stored()
    with pytest.raises(ArtifactRejected, match="没有记下产物的位置"):
        await artifact_io.fetch(
            store,
            {
                "object_key": "",
                "digest": "0" * 64,
                "format_version": 1,
                "runtime": {},
            },
        )


async def test_promoting_moves_it_under_the_version_key() -> None:
    """验证晋升操作将产物复制到版本对象键下。"""
    store, meta = await _stored()
    target = model_key(VERSION_ID)
    promoted = await artifact_io.promote(store, meta, target)
    assert promoted["object_key"] == target
    assert (
        store.objects[target][0] == store.objects[run_key(RUN_ID, NODE_ID)][0]
    )


async def test_promoting_a_vanished_artifact_gives_a_reason() -> None:
    """验证源产物缺失时晋升返回明确拒绝原因。"""
    store, meta = await _stored()
    await store.delete(run_key(RUN_ID, NODE_ID))
    with pytest.raises(ArtifactRejected, match="不在存储里"):
        await artifact_io.promote(store, meta, model_key(VERSION_ID))


async def test_the_cache_serves_the_second_read_without_the_store() -> None:
    """验证缓存命中时重复读取直接返回同一对象。"""
    store, meta = await _stored()
    cache = artifact_io.ArtifactCache()
    first = await artifact_io.fetch(store, meta, cache)
    store.objects.clear()
    assert await artifact_io.fetch(store, meta, cache) is first


def test_the_cache_evicts_the_least_recently_used() -> None:
    """验证缓存满载时优先淘汰最久未使用条目。"""
    cache = artifact_io.ArtifactCache(capacity=2)
    cache.put("a" * 64, "第一份")
    cache.put("b" * 64, "第二份")
    cache.get("a" * 64)
    cache.put("c" * 64, "第三份")
    assert cache.get("b" * 64) is None
    assert cache.get("a" * 64) == "第一份"
