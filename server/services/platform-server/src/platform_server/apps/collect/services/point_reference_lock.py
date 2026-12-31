"""协调台账引用与点位非强制删除，口径见 docs/COLLECT_DESIGN.md §5.2。"""

from collections.abc import Sequence
from hashlib import blake2b

from sqlalchemy import BigInteger, bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import acquire_tx_locks, dialect_name_of
from platform_server.settings import DB_SCHEMA
from timeseries import InvalidNodeKey, compose_node_key, split_node_key

_LOCK_NAMESPACE = b"dt-point-ref-v1"  # 点位引用锁命名空间
_ACQUIRE = text(  # 批量加锁语句
    "SELECT pg_advisory_xact_lock(ordered.lock_id) "
    "FROM (SELECT unnest(:lock_ids) AS lock_id ORDER BY lock_id) AS ordered"
).bindparams(bindparam("lock_ids", type_=ARRAY(BigInteger())))


async def lock_point_references(
    session: AsyncSession, node_keys: Sequence[str]
) -> None:
    """对指定点位标识建立引用协调保护。Args: session, node_keys。"""
    if dialect_name_of(session) == "postgresql":
        candidates = {_lock_id(node_key) for node_key in node_keys}
        locks = [item for item in candidates if item is not None]
        if locks:
            await session.execute(_ACQUIRE, {"lock_ids": locks})
        return
    normalized = [
        f"point-ref:{composed}"
        for node_key in node_keys
        if (composed := _normalized_key(node_key)) is not None
    ]
    if normalized:
        await acquire_tx_locks(session, normalized, schema=DB_SCHEMA)


def _normalized_key(node_key: str) -> str | None:
    """将点位标识规范化为稳定的字符串锁键。Args: node_key。"""
    try:
        source_id, code = split_node_key(node_key)
    except InvalidNodeKey:
        return None
    return compose_node_key(source_id, code)


def _lock_id(node_key: str) -> int | None:
    """将点位标识映射为稳定的锁编号。Args: node_key。"""
    composed = _normalized_key(node_key)
    if composed is None:
        return None
    digest = blake2b(
        composed.encode(), digest_size=8, person=_LOCK_NAMESPACE
    ).digest()
    return int.from_bytes(digest, "big", signed=True)
