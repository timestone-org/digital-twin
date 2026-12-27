"""提供运行参数只追加变更快照表的通用锁读与追加操作。"""

from typing import Any, Protocol

from sqlalchemy import desc, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped

from lib.db import acquire_tx_lock, dialect_name_of

LOCK_NAMESPACE = 38192  # 运行参数事务锁命名空间


class RuntimeParamChangeModel(Protocol):
    """约束运行参数变更快照 ORM 模型的列与构造契约。"""

    revision: Mapped[int]
    overrides: Mapped[dict[str, Any]]
    actor_id: Mapped[str]

    def __init__(self, *, overrides: dict[str, Any], actor_id: str) -> None:
        """构造运行参数变更快照记录。Args: overrides, actor_id。"""
        ...


async def read_overrides(
    session: AsyncSession,
    model: type[RuntimeParamChangeModel],
    *,
    lock_key: int,
    lock_name: str,
    schema: str,
    should_lock: bool = False,
) -> dict[str, Any]:
    """读取指定快照表的最新一份稀疏覆盖记录。

    Args: session, model, lock_key, lock_name, schema, should_lock。
    """
    if should_lock:
        if dialect_name_of(session) == "postgresql":
            await session.execute(
                text("SELECT pg_advisory_xact_lock(:ns, :key)"),
                {"ns": LOCK_NAMESPACE, "key": lock_key},
            )
        else:
            await acquire_tx_lock(session, lock_name, schema=schema)
    stmt = select(model.overrides).order_by(desc(model.revision)).limit(1)
    record = await session.scalar(stmt)
    return dict(record) if isinstance(record, dict) else {}


async def append_overrides(
    session: AsyncSession,
    model: type[RuntimeParamChangeModel],
    overrides: dict[str, Any],
    actor_id: str,
) -> None:
    """向指定快照表追加一条参数变更记录并刷入当前事务。

    Args: session, model, overrides, actor_id。
    """
    session.add(model(overrides=overrides, actor_id=actor_id))
    await session.flush()
