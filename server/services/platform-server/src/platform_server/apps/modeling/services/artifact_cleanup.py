"""管理模型发布结果相关的对象副本清理。"""

from asyncio import CancelledError
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from functools import partial

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit, commit_before_receipt
from lib.db.commit import CommitOutcomeUnknown
from lib.logging import get_logger
from lib.objectstore import ObjectStore, ObjectStoreError

_logger = get_logger("platform.modeling.artifact_cleanup")


def discard_after_commit(
    session: AsyncSession, store: ObjectStore | None, key: str
) -> None:
    """登记事务提交后删除指定对象副本的操作。

    Args: session, store, key。
    """
    if store is not None and key:
        after_commit(session, partial(discard, store, key))


async def discard(store: ObjectStore | None, key: str) -> None:
    """清理指定键前缀下的对象副本。Args: store, key。"""
    if store is None or not key:
        return
    try:
        await store.delete_prefix(key)
    except ObjectStoreError as error:
        _logger.warning(
            "modeling_model_bytes_cleanup_failed",
            "模型版本字节清理失败",
            object_key=key,
            error=error,
        )


@asynccontextmanager
async def publication_transaction(
    session: AsyncSession,
    store: ObjectStore | None,
    prepared_key: Callable[[], str],
    on_rollback: Callable[[], Awaitable[None]] | None = None,
) -> AsyncGenerator[None]:
    """管理模型发布提交并在确认失败时清理副本。

    Args: session, store, prepared_key, on_rollback。
    """
    try:
        yield
    except BaseException:
        await _discard_after_rollback(session, store, prepared_key())
        raise
    if not session.in_transaction():
        return
    try:
        await commit_before_receipt(session)
    except (CommitOutcomeUnknown, CancelledError):
        if key := prepared_key():
            _logger.warning(
                "modeling_publication_commit_unknown",
                "模型发布提交结果未确认，保留产物供核查",
                object_key=key,
            )
        raise
    except Exception:
        rolled_back = await _discard_after_rollback(
            session, store, prepared_key()
        )
        if rolled_back and on_rollback is not None:
            await on_rollback()
        raise


async def _discard_after_rollback(
    session: AsyncSession, store: ObjectStore | None, key: str
) -> bool:
    """回滚当前事务并在回滚成功后清理副本。

    Args: session, store, key。
    """
    try:
        await session.rollback()
    except Exception as error:
        _logger.warning(
            "modeling_publication_rollback_failed",
            "模型发布事务未能结束，保留产物供核查",
            object_key=key,
            error=error,
        )
        return False
    await discard(store, key)
    return True
