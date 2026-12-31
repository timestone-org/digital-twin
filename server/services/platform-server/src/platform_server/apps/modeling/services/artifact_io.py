"""提供模型产物的读取、归档搬运与本地缓存能力。"""

from collections import OrderedDict
from typing import Any

from lib.logging import get_logger
from lib.objectstore import ObjectNotFound, ObjectStore, ObjectStoreError
from platform_server.apps.modeling.services import artifact_store
from platform_server.apps.modeling.services.artifact_store import (
    MAX_ARTIFACT_BYTES,
    ArtifactRejected,
)
from platform_server.apps.modeling.services.jsonshape import as_dict, as_text

_logger = get_logger("platform.modeling.artifact")

_CACHE_CAPACITY = 4  # 单进程最大缓存模型数量


class ArtifactCache:
    """按内容摘要缓存已加载模型对象的容器。"""

    def __init__(self, capacity: int = _CACHE_CAPACITY) -> None:
        """初始化缓存容器及容量上限。Args: capacity。"""
        self._capacity = capacity
        self._items: OrderedDict[str, Any] = OrderedDict()

    def get(self, digest: str) -> Any | None:
        """按内容摘要读取缓存的模型对象。Args: digest。"""
        if digest not in self._items:
            return None
        self._items.move_to_end(digest)
        return self._items[digest]

    def put(self, digest: str, estimator: Any) -> None:
        """写入模型对象并按容量淘汰旧条目。Args: digest, estimator。"""
        self._items[digest] = estimator
        self._items.move_to_end(digest)
        while len(self._items) > self._capacity:
            self._items.popitem(last=False)


async def fetch(
    store: ObjectStore, meta: dict[str, Any], cache: ArtifactCache | None = None
) -> Any:
    """读取并加载模型产物，支持按摘要复用缓存。

    Args: store, meta, cache。
    """
    digest = as_text(meta.get("digest"))
    cached = None if cache is None else cache.get(digest)
    if cached is not None:
        return cached
    payload = await read_bytes(store, as_text(meta.get("object_key")))
    estimator = artifact_store.load(
        payload,
        digest=digest,
        format_version=_as_int(meta.get("format_version")),
        runtime={
            key: str(value)
            for key, value in as_dict(meta.get("runtime")).items()
        },
    )
    if cache is not None:
        cache.put(digest, estimator)
    return estimator


async def promote(
    store: ObjectStore, meta: dict[str, Any], target_key: str
) -> dict[str, Any]:
    """将产物复制至目标版本键并返回更新后的元信息。

    Args: store, meta, target_key。
    """
    source = as_text(meta.get("object_key"))
    try:
        await store.copy(source, target_key)
    except ObjectNotFound as error:
        raise ArtifactRejected(
            "这次运行的模型产物已经不在存储里了，请重跑一遍这条流水线再发布"
        ) from error
    except ObjectStoreError as error:
        raise ArtifactRejected(f"模型产物搬运失败：{error}") from error
    _logger.info(
        "modeling_artifact_promoted",
        "模型产物已归到版本名下",
        source_key=source,
        target_key=target_key,
    )
    return {**meta, "object_key": target_key}


async def read_bytes(store: ObjectStore, key: str) -> bytes:
    """读取指定键的模型产物字节并校验大小上限。Args: store, key。"""
    if not key:
        raise ArtifactRejected("这个模型版本没有记下产物的位置")
    try:
        payload = await store.get_bytes(key)
    except ObjectNotFound as error:
        raise ArtifactRejected(
            "模型产物已经不在存储里了，请重新训练并发布"
        ) from error
    except ObjectStoreError as error:
        raise ArtifactRejected(f"模型产物读不出来：{error}") from error
    if len(payload) > MAX_ARTIFACT_BYTES:
        raise ArtifactRejected(
            f"模型产物有 {len(payload) // (1024 * 1024)} MB，"
            f"超过 {MAX_ARTIFACT_BYTES // (1024 * 1024)} MB 上限，拒绝加载"
        )
    return payload


def _as_int(value: object) -> int:
    """将非布尔整数值原样返回，其余返回零。Args: value。"""
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return value
