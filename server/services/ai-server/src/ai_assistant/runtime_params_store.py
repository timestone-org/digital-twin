"""助手运行参数覆盖记录模型与读写接口。"""

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Identity, Text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from ai_assistant.settings import DB_SCHEMA
from ai_server.apps.runtime_params import store
from lib.db import (
    clock_default,
    make_declarative_base,
    portable_json,
    utc_datetime,
)

Base = make_declarative_base(DB_SCHEMA)

_LOCK_KEY = 1  # 助手运行参数事务锁键
_LOCK_NAME = "assistant:runtime_params"  # 跨方言事务锁键名


class AssistantRuntimeParamChange(Base):
    """助手运行参数只追加变更快照。"""

    __tablename__ = "assistant_runtime_param_changes"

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
    """读取助手最新一份稀疏覆盖快照。

    Args: session, should_lock。
    """
    return await store.read_overrides(
        session,
        AssistantRuntimeParamChange,
        lock_key=_LOCK_KEY,
        lock_name=_LOCK_NAME,
        schema=DB_SCHEMA,
        should_lock=should_lock,
    )


async def append_overrides(
    session: AsyncSession, overrides: dict[str, Any], actor_id: str
) -> None:
    """追加一条助手参数变更快照。

    Args: session, overrides, actor_id。
    """
    await store.append_overrides(
        session, AssistantRuntimeParamChange, overrides, actor_id
    )
