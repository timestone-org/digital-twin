"""知识库运行参数覆盖记录与向量布局探测。"""

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Identity, Text, desc, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from knowledge_server.apps.knowledge.crud.session_route import (
    is_milvus_vector,
    vector_session_of,
)
from knowledge_server.orm import Base
from knowledge_server.settings import DB_SCHEMA
from lib.db import (
    MILVUS_CAPABILITIES,
    acquire_tx_lock,
    clock_default,
    dialect_name_of,
    portable_json,
    utc_datetime,
)

_LOCK_NAMESPACE = 38192  # 事务锁命名空间
_LOCK_KEY = 2  # 知识库运行参数事务锁键
_LOCK_NAME = "knowledge:runtime_params"  # 跨方言事务锁键名
_WIDE = 2048  # 宽向量布局维数
_LAYOUT_COLUMNS = 3  # 向量布局须匹配的物理表数量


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
    if should_lock:
        if dialect_name_of(session) == "postgresql":
            await session.execute(
                text("SELECT pg_advisory_xact_lock(:ns, :key)"),
                {"ns": _LOCK_NAMESPACE, "key": _LOCK_KEY},
            )
        else:
            await acquire_tx_lock(session, _LOCK_NAME, schema=DB_SCHEMA)
    stmt = (
        select(KbRuntimeParamChange.overrides)
        .order_by(desc(KbRuntimeParamChange.revision))
        .limit(1)
    )
    record = await session.scalar(stmt)
    return dict(record) if isinstance(record, dict) else {}


async def append_overrides(
    session: AsyncSession, overrides: dict[str, Any], actor_id: str
) -> None:
    """追加一条知识库参数变更快照。

    Args: session, overrides, actor_id。
    """
    session.add(KbRuntimeParamChange(overrides=overrides, actor_id=actor_id))
    await session.flush()


async def supports_width(session: AsyncSession, width: int) -> bool:
    """校验数据库向量存储布局是否支持目标维数。

    Args: session, width。
    """
    if is_milvus_vector(session):
        return 1 <= width <= MILVUS_CAPABILITIES.max_dimensions
    target = vector_session_of(session)
    result = await target.scalar(
        text("""
        SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
        WHERE c.relnamespace='knowledge'::regnamespace AND c.relkind='r'
        AND c.relname IN ('kb_chunk_embeddings'||:suffix,
            'kb_generation_embeddings'||:suffix,
            'kb_ingest_vectors'||:suffix)
        AND a.attname='embedding' AND a.atttypmod=:width
        """),
        {"suffix": "_2048" if width == _WIDE else "", "width": width},
    )
    return result == _LAYOUT_COLUMNS
