"""提供模型目录集成测试的上下文数据容器。"""

from dataclasses import dataclass

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker


@dataclass(frozen=True)
class AppContext:
    """封装模型目录集成测试所需的应用、客户端与会话对象。"""

    client: httpx.AsyncClient
    app: FastAPI
    session: AsyncSession
    sessions: async_sessionmaker[AsyncSession]
