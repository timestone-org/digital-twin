"""提供只读事务在外部调用前提前结束并释放关系库与向量库连接的能力。"""

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.session_route import (
    vector_session_of,
)


async def released(session: AsyncSession) -> None:
    """在关系库与独立向量库会话存在活动事务时一并提交并释放连接。

    Args: session。
    """
    if session.in_transaction():
        await session.commit()
    vector_session = vector_session_of(session)
    if vector_session is not session and vector_session.in_transaction():
        await vector_session.commit()
