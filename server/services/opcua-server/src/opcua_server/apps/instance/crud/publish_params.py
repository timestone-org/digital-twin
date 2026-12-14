"""值推送参数版本记录的数据库读写（仅操作 `opcua` schema）。"""

from typing import Any

from sqlalchemy import desc, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from opcua_server.apps.instance.models.publish_param_change import (
    OpcuaPublishParamChange,
)

_LOCK_NAMESPACE = 38193
_LOCK_KEY = 1


async def read_latest(
    session: AsyncSession, *, should_lock: bool = False
) -> tuple[int, dict[str, Any]]:
    """读取最新版本号与稀疏覆盖字典；写入前加事务级咨询锁。

    Args: session, should_lock。
    """
    if should_lock:
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:ns, :key)"),
            {"ns": _LOCK_NAMESPACE, "key": _LOCK_KEY},
        )
    stmt = (
        select(
            OpcuaPublishParamChange.revision,
            OpcuaPublishParamChange.overrides,
        )
        .order_by(desc(OpcuaPublishParamChange.revision))
        .limit(1)
    )
    row = (await session.execute(stmt)).first()
    if row is None:
        return 0, {}
    revision, raw = row
    return int(revision), dict(raw)


async def append(
    session: AsyncSession, overrides: dict[str, Any], actor_id: str
) -> int:
    """追加一条参数变更记录并返回新版本号。

    Args: session, overrides, actor_id。
    """
    entry = OpcuaPublishParamChange(overrides=overrides, actor_id=actor_id)
    session.add(entry)
    await session.flush()
    return entry.revision
