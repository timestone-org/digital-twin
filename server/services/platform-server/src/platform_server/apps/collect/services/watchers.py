"""提供从实时通道订阅关系推导各数据源观看者集合的能力（ADR-0007）。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from lib.logging import get_logger
from platform_server.apps.collect.services.topics import (
    TOPIC_PREFIX,
    TOPIC_SEPARATOR,
    source_id_of,
)
from platform_server.apps.dashboard.services import ViewerSource
from platform_server.apps.dashboard.services.viewers import (
    ID_COLUMN,
    SUBSCRIPTION_TABLE,
    TOPIC_COLUMN,
)

_logger = get_logger("platform.collect.watchers")

# 查询采集主题订阅记录语句
_SELECT = (
    f"SELECT {TOPIC_COLUMN}, {ID_COLUMN}"  # noqa: S608
    f" FROM {SUBSCRIPTION_TABLE}"
    f" WHERE {TOPIC_COLUMN} LIKE :topic_prefix"
)
_TOPIC_PREFIX = f"{TOPIC_PREFIX}{TOPIC_SEPARATOR}%"  # 采集主题前缀模式


@dataclass(frozen=True)
class SubscriptionWatchers:
    """查询各数据源当前的活跃订阅集合。"""

    source: ViewerSource

    async def active(self) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
        """返回当前有活跃订阅的数据源及其订阅标识集合。"""
        rows = await self.source.fetch_all(
            _SELECT, {"topic_prefix": _TOPIC_PREFIX}
        )
        return group_by_source(rows)


def group_by_source(
    rows: Sequence[Mapping[str, object]],
) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
    """将订阅记录按数据源归并为订阅标识集合。Args: rows。"""
    grouped: dict[uuid.UUID, set[uuid.UUID]] = {}
    for row in rows:
        source_id = _source_of(row)
        subscription_id = _subscription_of(row)
        if source_id is None or subscription_id is None:
            continue
        grouped.setdefault(source_id, set()).add(subscription_id)
    return {
        source_id: frozenset(subscriptions)
        for source_id, subscriptions in grouped.items()
    }


def _source_of(row: Mapping[str, object]) -> uuid.UUID | None:
    """从订阅记录中解析数据源标识。Args: row。"""
    topic = row.get(TOPIC_COLUMN)
    if not isinstance(topic, str):
        return None
    return source_id_of(topic)


def _subscription_of(row: Mapping[str, object]) -> uuid.UUID | None:
    """从订阅记录中解析订阅标识。Args: row。"""
    subscription = row.get(ID_COLUMN)
    if isinstance(subscription, uuid.UUID):
        return subscription
    if not isinstance(subscription, str):
        return None
    try:
        return uuid.UUID(subscription)
    except ValueError:
        _logger.warning(
            "subscription_row_malformed", "订阅行的标识不是 UUID，已跳过"
        )
        return None
