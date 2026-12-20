"""提供只读事务释放与数据库完整性约束名称提取能力。"""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession


async def release_read_transaction(session: AsyncSession) -> None:
    """结束当前只读事务以归还连接。Args: session。"""
    await session.rollback()


def violated_constraint(error: IntegrityError) -> str | None:
    """提取完整性错误关联的约束名称。Args: error。"""
    cause = getattr(error.orig, "__cause__", None)
    return getattr(cause, "constraint_name", None)
