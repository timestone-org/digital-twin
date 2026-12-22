"""提供只读事务释放与数据库完整性约束名称提取能力。"""

from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import classify_db_error, paired_sessions_of


async def release_read_transaction(session: AsyncSession) -> None:
    """结束当前主会话及附属配对会话的只读事务以归还连接。Args: session。"""
    await session.rollback()
    for secondary in paired_sessions_of(session):
        await secondary.rollback()


def violated_constraint(error: DBAPIError) -> str | None:
    """提取数据库异常关联的约束名称。Args: error。"""
    return classify_db_error(error).constraint_name
