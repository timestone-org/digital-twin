"""提供只读事务在外部调用前提前结束的能力。"""

from sqlalchemy.ext.asyncio import AsyncSession


async def released(session: AsyncSession) -> None:
    """在会话存在活动事务时提交并释放当前连接。Args: session。"""
    if session.in_transaction():
        await session.commit()
