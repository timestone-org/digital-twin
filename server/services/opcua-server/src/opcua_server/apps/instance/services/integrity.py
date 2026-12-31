"""提供数据库完整性与检查约束冲突到领域异常的映射能力。"""

from collections.abc import Callable, Mapping

from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import classify_db_error
from lib.errors import AppError

# 约束名 → 造冲突异常的工厂
ConflictMap = Mapping[str, Callable[[], AppError]]


def violated_constraint(error: DBAPIError) -> str | None:
    """提取数据库异常关联的约束名称。Args: error。"""
    return classify_db_error(error).constraint_name


async def flush_or_conflict(
    session: AsyncSession, conflicts: ConflictMap
) -> None:
    """提交会话变更并将已登记的完整性或检查约束冲突转为领域异常。

    Args: session, conflicts。
    """
    try:
        await session.flush()
    except DBAPIError as error:
        make = conflicts.get(violated_constraint(error) or "")
        if make is None:
            raise
        raise make() from error
