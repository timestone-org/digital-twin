"""提供基于实时订阅关系推导大屏活跃观看者集合的功能。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from lib.db import Database
from lib.errors import DependencyUnavailable
from lib.logging import get_logger
from platform_server.apps.dashboard.services.topics import (
    TOPIC_PREFIX,
    TOPIC_SEPARATOR,
    dashboard_id_of,
)

_logger = get_logger("platform.dashboard.viewers")

SUBSCRIPTION_SCHEMA = "realtime"  # 订阅表所属模式名
SUBSCRIPTION_TABLE = f"{SUBSCRIPTION_SCHEMA}.subscription"  # 订阅表全限定名
TOPIC_COLUMN = "topic"  # 订阅表主题列名
ID_COLUMN = "id"  # 订阅表主键列名

_READ_ONLY = text("SET TRANSACTION READ ONLY")  # 只读事务声明语句
_SELECT = (  # 按主题前缀查询订阅记录的语句
    f"SELECT {TOPIC_COLUMN}, {ID_COLUMN}"  # noqa: S608
    f" FROM {SUBSCRIPTION_TABLE}"
    f" WHERE {TOPIC_COLUMN} LIKE :topic_prefix"
)
_TOPIC_PREFIX = f"{TOPIC_PREFIX}{TOPIC_SEPARATOR}%"  # 大屏主题前缀匹配条件


class ViewerSource(Protocol):
    """定义订阅关系的最小只读查询协议。"""

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并返回结果行映射列表。

        Args: sql, params。
        """
        ...


@dataclass(frozen=True)
class ReadOnlyViewerSource:
    """提供访问订阅表的只读查询数据源。"""

    database: Database

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并返回按列名映射的结果行。

        Args: sql, params。
        """
        try:
            async with self.database.session() as session:
                await session.execute(_READ_ONLY)
                rows = await session.execute(text(sql), dict(params))
                return [dict(row) for row in rows.mappings().all()]
        except SQLAlchemyError as error:
            raise DependencyUnavailable(
                "订阅关系暂时读不了", context={"dependency": "postgres"}
            ) from error


@dataclass(frozen=True)
class SubscriptionViewers:
    """负责将订阅关系汇总为按大屏分组的活跃订阅集合。"""

    source: ViewerSource

    async def active(self) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
        """获取当前存在观看订阅的大屏及其订阅标识集合。"""
        rows = await self.source.fetch_all(
            _SELECT, {"topic_prefix": _TOPIC_PREFIX}
        )
        return group_by_dashboard(rows)


def group_by_dashboard(
    rows: Sequence[Mapping[str, object]],
) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
    """将订阅记录按大屏标识归并并忽略无效记录。

    Args: rows。
    """
    grouped: dict[uuid.UUID, set[uuid.UUID]] = {}
    for row in rows:
        dashboard_id = _dashboard_of(row)
        subscription_id = _subscription_of(row)
        if dashboard_id is None or subscription_id is None:
            continue
        grouped.setdefault(dashboard_id, set()).add(subscription_id)
    return {
        dashboard_id: frozenset(subscriptions)
        for dashboard_id, subscriptions in grouped.items()
    }


def _dashboard_of(row: Mapping[str, object]) -> uuid.UUID | None:
    """从订阅记录中解析大屏标识。

    Args: row。
    """
    topic = row.get(TOPIC_COLUMN)
    if not isinstance(topic, str):
        return None
    return dashboard_id_of(topic)


def _subscription_of(row: Mapping[str, object]) -> uuid.UUID | None:
    """从订阅记录中解析订阅主键标识。

    Args: row。
    """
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
