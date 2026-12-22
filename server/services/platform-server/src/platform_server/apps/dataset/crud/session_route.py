"""提供台账时序记录访问会话的透明路由键与解析入口。"""

from collections.abc import Mapping
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

TIMESERIES_SESSION_KEY = "platform.timeseries_session"  # 独立时序会话上下文键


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
