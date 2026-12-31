"""清理已删除训练与模型资源对应的对象产物。"""

import asyncio
import uuid
from datetime import datetime
from itertools import batched

from lib.logging import get_logger
from lib.objectstore import ObjectStore, ObjectStoreError
from platform_server.apps.modeling.crud import artifact_cleanup
from platform_server.apps.modeling.services.sessions import Sessions

_logger = get_logger("platform.modeling.deleted_artifacts")
_BATCH_SIZE = 32  # 单次认领清理批次大小
_CONCURRENCY = 8  # 单批并发删除上限
_OBJECT_TIMEOUT_S = 5  # 单个对象删除超时秒数


async def sweep(sessions: Sessions, store: ObjectStore, now: datetime) -> None:
    """认领并清理一批产物。Args: sessions, store, now。"""
    async with sessions.session() as session:
        claimed = await artifact_cleanup.claim(session, now, _BATCH_SIZE)
    for batch in batched(claimed, _CONCURRENCY):
        completed = await asyncio.gather(
            *(_discard(store, identity, key) for identity, key in batch)
        )
        async with sessions.session() as session:
            await artifact_cleanup.finish(
                session,
                [identity for identity in completed if identity is not None],
            )


async def _discard(
    store: ObjectStore, identity: uuid.UUID, key: str
) -> uuid.UUID | None:
    """删除单个对象或前缀并返回清理任务标识。

    Args: store, identity, key。
    """
    try:
        async with asyncio.timeout(_OBJECT_TIMEOUT_S):
            if key.endswith("/"):
                await store.delete_prefix(key)
            else:
                await store.delete(key)
    except (ObjectStoreError, TimeoutError) as error:
        _logger.warning(
            "modeling_deleted_artifact_cleanup_failed",
            "已删除资源的对象清理失败",
            cleanup_id=str(identity),
            error=error,
        )
        return None
    return identity
