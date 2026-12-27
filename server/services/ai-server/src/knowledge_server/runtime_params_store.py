"""知识库运行参数覆盖记录与向量布局探测。"""

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Identity, Text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from ai_server.apps.runtime_params import store
from knowledge_server.apps.knowledge.crud import reembedding
from knowledge_server.orm import Base
from knowledge_server.settings import DB_SCHEMA
from lib.db import (
    clock_default,
    portable_json,
    utc_datetime,
)

_LOCK_KEY = 2  # 知识库运行参数事务锁键
_LOCK_NAME = "knowledge:runtime_params"  # 跨方言事务锁键名


class KbRuntimeParamChange(Base):
    """知识库运行参数只追加变更快照。"""

    __tablename__ = "kb_runtime_param_changes"

    revision: Mapped[int] = mapped_column(
        BigInteger, Identity(always=True), primary_key=True
    )
    overrides: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )
    actor_id: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(),
        nullable=False,
        server_default=clock_default(),
    )


async def read_overrides(
    session: AsyncSession, *, should_lock: bool = False
) -> dict[str, Any]:
    """读取知识库最新一份稀疏覆盖快照。

    Args: session, should_lock。
    """
    return await store.read_overrides(
        session,
        KbRuntimeParamChange,
        lock_key=_LOCK_KEY,
        lock_name=_LOCK_NAME,
        schema=DB_SCHEMA,
        should_lock=should_lock,
    )


async def append_overrides(
    session: AsyncSession, overrides: dict[str, Any], actor_id: str
) -> None:
    """追加一条知识库参数变更快照。

    Args: session, overrides, actor_id。
    """
    await store.append_overrides(
        session, KbRuntimeParamChange, overrides, actor_id
    )


async def supports_width(session: AsyncSession, width: int) -> bool:
    """校验数据库向量存储布局是否支持目标维数。

    Args: session, width。
    """
    if width <= 0:
        return False
    return await reembedding.index_dimensions(session, width) == width
