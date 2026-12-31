"""提供并发写入时唯一约束冲突的业务异常转换。"""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import classify_db_error, dialect_name_of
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
        classified = classify_db_error(
            error, dialect_name=dialect_name_of(session)
        )
        if classified.constraint_name != constraint:
            raise
        raise taken from error
