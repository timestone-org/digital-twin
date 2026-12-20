"""提供数据库事务提交失败场景的测试辅助函数。"""

from collections.abc import AsyncGenerator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

type SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


def deferred_commit_failure(open_session: SessionFactory) -> SessionFactory:
    """包装会话工厂，使其产出的会话在提交时触发延迟唯一约束失败。

    Args: open_session。
    """

    @asynccontextmanager
    async def session() -> AsyncGenerator[AsyncSession]:
        """创建一个在提交阶段必然触发唯一约束冲突的异步会话上下文。"""
        async with open_session() as db:
            await db.execute(
                text(
                    "CREATE TEMP TABLE qa_deferred_unique "
                    "(n int UNIQUE DEFERRABLE INITIALLY DEFERRED) "
                    "ON COMMIT DROP"
                )
            )
            await db.execute(
                text("INSERT INTO qa_deferred_unique VALUES (1),(1)")
            )
            yield db

    return session
