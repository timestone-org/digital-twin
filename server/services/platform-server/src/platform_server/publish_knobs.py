"""发布循环运行参数读取与边界收敛。"""

from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.runtime_params.catalog import (
    SECTION_DASHBOARD,
    ParamValue,
)
from platform_server.apps.runtime_params.services import param_service
from platform_server.settings import (
    PUBLISH_MAX_ITEMS_CEILING,
    PUBLISH_WINDOW_FLOOR_MS,
    Settings,
)

MS_PER_S = 1000  # 秒到毫秒换算系数


@dataclass(frozen=True)
class PublishKnobs:
    """发布循环当前生效的运行参数。"""

    window_s: float
    reconcile_interval_s: float
    max_items: int


class Sessions(Protocol):
    """提供异步数据库会话上下文的协议。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """创建数据库会话上下文。"""
        ...


async def read_knobs(sessions: Sessions, settings: Settings) -> PublishKnobs:
    """读取大屏分组运行参数并收敛为有效配置。Args: sessions, settings。"""
    async with sessions.session() as session:
        values = await param_service.effective_values(
            session, settings=settings, section=SECTION_DASHBOARD
        )
    return knobs_of(
        values,
        window_ms=settings.publish_window_ms,
        reconcile_s=settings.publish_reconcile_interval_s,
        max_items=settings.publish_max_items,
        lease_ttl_s=settings.publish_lease_ttl_s,
    )


def knobs_of(
    values: dict[str, ParamValue],
    *,
    window_ms: float,
    reconcile_s: float,
    max_items: int,
    lease_ttl_s: float,
) -> PublishKnobs:
    """将运行参数映射收敛为有效旋钮配置。

    Args: values, window_ms, reconcile_s, max_items, lease_ttl_s。
    """
    window = max(
        _number_or(values.get("publish_window_ms"), window_ms),
        PUBLISH_WINDOW_FLOOR_MS,
    )
    reconcile = _number_or(
        values.get("publish_reconcile_interval_s"), reconcile_s
    )
    items = int(_number_or(values.get("publish_max_items"), max_items))
    return PublishKnobs(
        window_s=min(window / MS_PER_S, lease_ttl_s / 2),
        reconcile_interval_s=reconcile if reconcile > 0 else reconcile_s,
        max_items=min(max(items, 1), PUBLISH_MAX_ITEMS_CEILING),
    )


def _number_or(raw: object, fallback: float) -> float:
    """提取数值并在类型不符时返回默认值。Args: raw, fallback。"""
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return fallback
    return raw
