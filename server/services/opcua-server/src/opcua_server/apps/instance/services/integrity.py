"""提供数据库完整性冲突到领域异常的映射能力。"""

from collections.abc import Callable, Mapping

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError

# 约束名 → 造冲突异常的工厂
ConflictMap = Mapping[str, Callable[[], AppError]]


def violated_constraint(error: IntegrityError) -> str | None:
    """提取完整性错误关联的约束名称。Args: error。"""
    cause = getattr(error.orig, "__cause__", None)
    return getattr(cause, "constraint_name", None) or getattr(
        error.orig, "constraint_name", None
    )


async def flush_or_conflict(
    session: AsyncSession, conflicts: ConflictMap
) -> None:
    """提交会话变更并将已登记的完整性冲突转为领域异常。

    Args: session, conflicts。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        make = conflicts.get(violated_constraint(error) or "")
        if make is None:
            raise
        raise make() from error
