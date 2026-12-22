"""提供台账时序记录访问会话与存储引擎的透明路由键与解析入口。"""

from collections.abc import Mapping
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.crud.store import DatasetRecordStore

TIMESERIES_SESSION_KEY = "platform.timeseries_session"  # 独立时序会话上下文键
DATASET_RECORD_STORE_KEY = "platform.dataset_record_store"  # 非关系时序存储键


def record_session_of(session: AsyncSession) -> AsyncSession:
    """返回台账时序记录读写会话，未绑定独立时序库时沿用原会话。

    Args: session。
    """
    info: object = getattr(session, "info", None)
    if not isinstance(info, Mapping):
        return session
    bound: object = cast("Mapping[object, object]", info).get(
        TIMESERIES_SESSION_KEY
    )
    return bound if isinstance(bound, AsyncSession) else session


def record_store_of(session: AsyncSession) -> DatasetRecordStore | None:
    """解析会话绑定的台账记录存储引擎，使用关系会话时返回空。

    Args: session。
    """
    info: object = getattr(session, "info", None)
    if not isinstance(info, Mapping):
        return None
    bound: object = cast("Mapping[object, object]", info).get(
        DATASET_RECORD_STORE_KEY
    )
    return bound if isinstance(bound, DatasetRecordStore) else None
