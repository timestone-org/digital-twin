"""提供从实时通道订阅表推导活跃台账观看者集合的能力。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from lib.logging import get_logger
from platform_server.apps.dashboard.services import ViewerSource
from platform_server.apps.dashboard.services.viewers import (
    ID_COLUMN,
    SUBSCRIPTION_TABLE,
    TOPIC_COLUMN,
)
from platform_server.apps.dataset.services.topics import (
    TOPIC_PREFIX,
    TOPIC_SEPARATOR,
    table_id_of,
)

_logger = get_logger("platform.dataset.watchers")

# 查询台账主题订阅记录语句
_SELECT = (
    f"SELECT {TOPIC_COLUMN}, {ID_COLUMN}"  # noqa: S608
    f" FROM {SUBSCRIPTION_TABLE}"
    f" WHERE {TOPIC_COLUMN} LIKE :topic_prefix"
)
_TOPIC_PREFIX = f"{TOPIC_PREFIX}{TOPIC_SEPARATOR}%"  # 台账主题前缀模式


@dataclass(frozen=True)
class DatasetWatchers:
    """查询各台账当前的活跃订阅集合。"""

    source: ViewerSource

    async def active(self) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
        """返回当前存在活跃订阅的台账及其订阅标识集合。"""
        rows = await self.source.fetch_all(
            _SELECT, {"topic_prefix": _TOPIC_PREFIX}
        )
        return group_by_table(rows)


def group_by_table(
    rows: Sequence[Mapping[str, object]],
) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
    """将订阅记录按台账标识归并为订阅标识集合。Args: rows。"""
    grouped: dict[uuid.UUID, set[uuid.UUID]] = {}
    for row in rows:
        table_id = _table_of(row)
        subscription_id = _subscription_of(row)
        if table_id is None or subscription_id is None:
            continue
        grouped.setdefault(table_id, set()).add(subscription_id)
    return {
        table_id: frozenset(subscriptions)
        for table_id, subscriptions in grouped.items()
    }


def _table_of(row: Mapping[str, object]) -> uuid.UUID | None:
    """从订阅记录中解析台账标识。Args: row。"""
    topic = row.get(TOPIC_COLUMN)
    if not isinstance(topic, str):
        return None
    return table_id_of(topic)


def _subscription_of(row: Mapping[str, object]) -> uuid.UUID | None:
    """从订阅记录中解析订阅主键标识。Args: row。"""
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
