"""助手运行参数覆盖记录（仅操作 `assistant` schema，ADR-0003/ADR-0066）。"""

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, DateTime, Identity, Text, desc, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from ai_assistant.settings import DB_SCHEMA
from lib.db import make_declarative_base

Base = make_declarative_base(DB_SCHEMA)

_LOCK_NAMESPACE = 38192
_LOCK_KEY = 1


class AssistantRuntimeParamChange(Base):
    """助手运行参数只追加变更快照。"""

    __tablename__ = "assistant_runtime_param_changes"

    revision: Mapped[int] = mapped_column(
        BigInteger, Identity(always=True), primary_key=True
    )
    overrides: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    actor_id: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )


async def read_overrides(
    session: AsyncSession, *, should_lock: bool = False
) -> dict[str, Any]:
    """读取助手最新一份稀疏覆盖快照；写入前先拿模块级事务锁。

    Args: session, should_lock。
    """
    if should_lock:
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:ns, :key)"),
            {"ns": _LOCK_NAMESPACE, "key": _LOCK_KEY},
        )
    stmt = (
        select(AssistantRuntimeParamChange.overrides)
        .order_by(desc(AssistantRuntimeParamChange.revision))
        .limit(1)
    )
    record = await session.scalar(stmt)
    return dict(record) if isinstance(record, dict) else {}


async def append_overrides(
    session: AsyncSession, overrides: dict[str, Any], actor_id: str
) -> None:
    """追加一条助手参数变更快照，重置写入空字典。

    Args: session, overrides, actor_id。
    """
    session.add(
        AssistantRuntimeParamChange(overrides=overrides, actor_id=actor_id)
    )
    await session.flush()
