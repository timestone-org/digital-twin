"""提供并发写入时唯一约束冲突的业务异常转换。"""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError


async def flush_unique(
    session: AsyncSession, *, constraint: str, taken: AppError
) -> None:
    """刷新会话并将指定唯一约束冲突转换为业务异常。

    Args: session, constraint（约束名）, taken（冲突异常）。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        cause = getattr(error.orig, "__cause__", None)
        if getattr(cause, "constraint_name", None) != constraint:
            raise
        raise taken from error
