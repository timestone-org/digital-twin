"""提供基于实时订阅关系推导大屏活跃观看者集合的功能。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol, cast

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from lib.db import Database, dialect_name_of, validate_namespace_identifier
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
CONNECTION_COLUMN = "connection_id"  # 订阅表连接标识列名

_READ_ONLY = text("SET TRANSACTION READ ONLY")  # 只读事务声明语句
_SELECT = (  # 按主题前缀查询订阅记录的语句
    f"SELECT {TOPIC_COLUMN}, {ID_COLUMN}, {CONNECTION_COLUMN}"  # noqa: S608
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


def _translate_subscription_sql(database: Database, sql: str) -> str:
    """在非 PostgreSQL 方言下按命名空间映射改写订阅表限定名。

    Args: database, sql。
    """
    options = database.engine.sync_engine.get_execution_options()
    raw_map = options.get("schema_translate_map")
    if not isinstance(raw_map, Mapping):
        return sql
    translate_map = cast("Mapping[str, str]", raw_map)
    physical = translate_map.get(SUBSCRIPTION_SCHEMA)
    if not isinstance(physical, str) or not physical:
        return sql
    safe = validate_namespace_identifier(physical)
    quoted_schema = (
        f"`{safe}`" if database.dialect_name == "mysql" else f'"{safe}"'
    )
    return sql.replace(f"{SUBSCRIPTION_SCHEMA}.", f"{quoted_schema}.")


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
                if dialect_name_of(session) == "postgresql":
                    await session.execute(_READ_ONLY)
                    statement = sql
                else:
                    statement = _translate_subscription_sql(self.database, sql)
                rows = await session.execute(text(statement), dict(params))
                return [dict(row) for row in rows.mappings().all()]
        except SQLAlchemyError as error:
            raise DependencyUnavailable(
                "订阅关系暂时读不了", context={"dependency": "postgres"}
            ) from error


@dataclass(frozen=True)
class ActiveAudience:
    """表示单张大屏当前的订阅集合及可选的连接标识映射。"""

    subscriptions: frozenset[uuid.UUID]
    connections: Mapping[uuid.UUID, uuid.UUID]


@dataclass(frozen=True)
class SubscriptionViewers:
    """负责将订阅关系汇总为按大屏分组的活跃订阅集合。"""

    source: ViewerSource

    async def active(self) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
        """获取当前存在观看订阅的大屏及其订阅标识集合。"""
        audiences = await self.active_audiences()
        return {
            dashboard_id: audience.subscriptions
            for dashboard_id, audience in audiences.items()
        }

    async def active_audiences(self) -> dict[uuid.UUID, ActiveAudience]:
        """获取当前活跃大屏的订阅集合与连接标识映射。"""
        rows = await self.source.fetch_all(
            _SELECT, {"topic_prefix": _TOPIC_PREFIX}
        )
        return group_audiences(rows)


def group_by_dashboard(
    rows: Sequence[Mapping[str, object]],
) -> dict[uuid.UUID, frozenset[uuid.UUID]]:
    """将订阅记录按大屏标识归并并忽略无效记录。

    Args: rows。
    """
    return {
        dashboard_id: audience.subscriptions
        for dashboard_id, audience in group_audiences(rows).items()
    }


def group_audiences(
    rows: Sequence[Mapping[str, object]],
) -> dict[uuid.UUID, ActiveAudience]:
    """将订阅记录按大屏归并为订阅集合与连接映射。Args: rows。"""
    subs: dict[uuid.UUID, set[uuid.UUID]] = {}
    conns: dict[uuid.UUID, dict[uuid.UUID, uuid.UUID]] = {}
    for row in rows:
        dashboard_id = _dashboard_of(row)
        subscription_id = _subscription_of(row)
        if dashboard_id is None or subscription_id is None:
            continue
        subs.setdefault(dashboard_id, set()).add(subscription_id)
        connection_id = _uuid_field(row, CONNECTION_COLUMN)
        if connection_id is not None:
            conns.setdefault(dashboard_id, {})[subscription_id] = connection_id
    return {
        dashboard_id: ActiveAudience(
            subscriptions=frozenset(subscriptions),
            connections=conns.get(dashboard_id, {}),
        )
        for dashboard_id, subscriptions in subs.items()
    }


def _dashboard_of(row: Mapping[str, object]) -> uuid.UUID | None:
    """从订阅记录中解析大屏标识。

    Args: row。
    """
    topic = row.get(TOPIC_COLUMN)
    if not isinstance(topic, str):
        return None
    return dashboard_id_of(topic)


def _uuid_field(row: Mapping[str, object], key: str) -> uuid.UUID | None:
    """从映射记录中解析可选的 UUID 字段。Args: row, key。"""
    raw = row.get(key)
    if isinstance(raw, uuid.UUID):
        return raw
    if not isinstance(raw, str):
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None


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
