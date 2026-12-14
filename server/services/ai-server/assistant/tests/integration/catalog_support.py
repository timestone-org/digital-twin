"""单例回滚的模型管理测试上下文。"""

from dataclasses import dataclass

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker


@dataclass(frozen=True)
class AppContext:
    client: httpx.AsyncClient
    app: FastAPI
    session: AsyncSession
    sessions: async_sessionmaker[AsyncSession]
