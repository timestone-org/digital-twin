"""在发布可重放的回执前确认跨方言数据库事务。"""

from collections.abc import Mapping
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db.errors import classify_db_error
from lib.db.hooks import run_after_commit_hooks
from lib.errors import DependencyUnavailable

PAIRED_SESSIONS_KEY = (
    "lib.db.paired_sessions"  # 需随主事务确认提交的附属会话列表键
)


class CommitOutcomeUnknown(DependencyUnavailable):
    """提交应答丢失，数据库可能已保存此次操作。"""

    is_outcome_unknown = True
    is_retryable = False


def register_paired_session(
    session: AsyncSession, secondary: AsyncSession
) -> None:
    """将附属存储层会话登记到主会话，确保提交前确认一并落盘。

    Args: session, secondary。
    """
    raw_info: object = getattr(session, "info", None)
    if not isinstance(raw_info, dict):
        return
    info = cast("dict[object, object]", raw_info)
    existing = info.get(PAIRED_SESSIONS_KEY)
    if not isinstance(existing, list):
        paired: list[AsyncSession] = [secondary]
        info[PAIRED_SESSIONS_KEY] = paired
        return
    paired_items = cast("list[object]", existing)
    if secondary not in paired_items:
        paired_items.append(secondary)


def paired_sessions_of(session: AsyncSession) -> list[AsyncSession]:
    """提取登记在主会话上的全部附属会话实例。

    Args: session。
    """
    info: object = getattr(session, "info", None)
    if not isinstance(info, Mapping):
        return []
    raw: object = cast("Mapping[object, object]", info).get(PAIRED_SESSIONS_KEY)
    if not isinstance(raw, list):
        return []
    items = cast("list[object]", raw)
    return [item for item in items if isinstance(item, AsyncSession)]


def _aborted(error: Exception) -> bool:
    """判断数据库是否明确报告事务未提交。

    Args: error。
    """
    classified = classify_db_error(error)
    return (
        classified.is_confirmed_rollback and not classified.is_outcome_unknown
    )


async def commit_before_receipt(session: AsyncSession) -> None:
    """确认提交主会话与附属会话并执行提交后回调，再允许写入幂等回执。

    Args: session。
    """
    try:
        await session.commit()
    except Exception as error:
        if _aborted(error):
            await session.rollback()
            raise
        raise CommitOutcomeUnknown(
            "数据库提交结果未确认，请先核对操作结果"
        ) from error
    for secondary in paired_sessions_of(session):
        try:
            await secondary.commit()
        except Exception as error:
            raise CommitOutcomeUnknown(
                "附属数据库提交结果未确认，请先核对操作结果"
            ) from error
    await run_after_commit_hooks(session)
