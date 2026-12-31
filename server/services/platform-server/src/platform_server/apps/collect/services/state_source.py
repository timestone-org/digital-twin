"""提供数据源采集运行态的只读查询能力（ADR-0003、ADR-0017）。"""

import asyncio
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import Column, Integer, MetaData, Table, Text, select
from sqlalchemy.exc import SQLAlchemyError

from collectwire import (
    ERROR_CATEGORY_COLUMN,
    ERROR_DETAIL_COLUMN,
    LEADER_COLUMN,
    POINT_COUNT_COLUMN,
    SOURCE_COLUMN,
    STATE_COLUMN,
    STATE_COLUMNS,
    STATE_ONLINE,
    STATE_TABLE_NAME,
    STATE_UNKNOWN,
    STATES,
    UPDATED_COLUMN,
)
from lib.db import Database, portable_uuid, utc_datetime
from lib.logging import get_logger
from platform_server.apps.collect.crud import HistorySource
from platform_server.apps.collect.errors import HistoryUnavailable
from timeseries import HISTORY_SCHEMA

_logger = get_logger("platform.collect.state")
LIVE_STATUS_TIMEOUT_S = 1.0  # 在线状态查询超时秒数

STATE_TABLE = f"{HISTORY_SCHEMA}.{STATE_TABLE_NAME}"  # 采集运行态表限定名
_STATE_METADATA = MetaData(schema=HISTORY_SCHEMA)  # 运行态表查询元数据


def _state_column(name: str) -> Column[Any]:
    """按运行态列名返回带跨方言类型的核心表列定义。Args: name。"""
    if name == SOURCE_COLUMN:
        return Column(name, portable_uuid())
    if name == POINT_COUNT_COLUMN:
        return Column(name, Integer())
    if name == UPDATED_COLUMN:
        return Column(name, utc_datetime())
    return Column(name, Text())


_STATE_CORE_TABLE = Table(  # 跨方言查询用运行态核心表定义
    STATE_TABLE_NAME,
    _STATE_METADATA,
    *(_state_column(name) for name in STATE_COLUMNS),
)

# 批量查询数据源运行态语句
_SELECT = (
    f"SELECT {', '.join(STATE_COLUMNS)}"  # noqa: S608
    f" FROM {STATE_TABLE}"
    f" WHERE {SOURCE_COLUMN} = ANY(:source_ids)"
)


@dataclass(frozen=True)
class SourceRuntime:
    """单个数据源的当前采集运行态。"""

    state: str
    point_count: int
    error_category: str | None
    error_detail: str | None
    leader_instance: str | None
    updated_at: datetime | None


# 未知采集运行态默认值
UNKNOWN = SourceRuntime(
    state=STATE_UNKNOWN,
    point_count=0,
    error_category=None,
    error_detail=None,
    leader_instance=None,
    updated_at=None,
)


@dataclass(frozen=True)
class SourceStateSource:
    """按数据源批量读取采集运行态。"""

    history: HistorySource
    database: Database | None = None

    async def _fetch_rows(
        self, source_ids: Sequence[uuid.UUID]
    ) -> list[dict[str, object]]:
        """优先经关系库核心表查询，未绑定独立关系库时回退只读历史源。

        Args: source_ids。
        """
        if self.database is None:
            return await self.history.fetch_all(
                _SELECT, {"source_ids": [str(item) for item in source_ids]}
            )
        statement = select(_STATE_CORE_TABLE).where(
            _STATE_CORE_TABLE.c[SOURCE_COLUMN].in_(list(source_ids))
        )
        try:
            async with self.database.session() as session:
                rows = await session.execute(statement)
                return [dict(row) for row in rows.mappings().all()]
        except SQLAlchemyError as error:
            raise HistoryUnavailable("采集运行态暂时不可读") from error

    async def read(
        self, source_ids: Sequence[uuid.UUID], *, is_strict: bool = False
    ) -> dict[uuid.UUID, SourceRuntime]:
        """按数据源批量读取采集运行态。Args: source_ids, is_strict。"""
        if not source_ids:
            return {}
        try:
            rows = await self._fetch_rows(source_ids)
        except HistoryUnavailable as error:
            if is_strict:
                raise
            _logger.warning(
                "collect_state_read_failed",
                "读采集运行态失败，本次按「还不知道」显示",
                error_type=type(error).__name__,
            )
            return {}
        return decode_rows(rows)

    async def online_ids(
        self, source_ids: Sequence[uuid.UUID]
    ) -> frozenset[uuid.UUID]:
        """筛选当前确认在线的数据源标识集合。Args: source_ids。"""
        try:
            async with asyncio.timeout(LIVE_STATUS_TIMEOUT_S):
                states = await self.read(source_ids, is_strict=True)
        except (HistoryUnavailable, OSError) as error:
            _logger.warning(
                "collect_live_state_unavailable",
                "读取采集运行态失败，本批快照按陈旧推送",
                sources=len(source_ids),
                error_type=type(error).__name__,
            )
            return frozenset()
        return frozenset(
            source_id
            for source_id, runtime in states.items()
            if runtime.state == STATE_ONLINE
        )


def decode_rows(
    rows: Sequence[Mapping[str, object]],
) -> dict[uuid.UUID, SourceRuntime]:
    """将查询结果行解码为数据源运行态映射。Args: rows。"""
    found: dict[uuid.UUID, SourceRuntime] = {}
    for row in rows:
        source_id = _uuid_of(row.get(SOURCE_COLUMN))
        if source_id is None:
            continue
        found[source_id] = _runtime_of(row)
    return found


def _runtime_of(row: Mapping[str, object]) -> SourceRuntime:
    """将单行记录转换为运行态对象。Args: row。"""
    updated_at = row.get(UPDATED_COLUMN)
    return SourceRuntime(
        state=_state_of(row.get(STATE_COLUMN)),
        point_count=_int_of(row.get(POINT_COUNT_COLUMN)),
        error_category=_text_of(row.get(ERROR_CATEGORY_COLUMN)),
        error_detail=_text_of(row.get(ERROR_DETAIL_COLUMN)),
        leader_instance=_text_of(row.get(LEADER_COLUMN)),
        updated_at=updated_at if isinstance(updated_at, datetime) else None,
    )


def _state_of(value: object) -> str:
    """将原始状态值归一化为受支持的运行态取值。Args: value。"""
    if isinstance(value, str) and value in STATES:
        return value
    return STATE_UNKNOWN


def _uuid_of(value: object) -> uuid.UUID | None:
    """将原始值解析为 UUID，非法时返回空。Args: value。"""
    if isinstance(value, uuid.UUID):
        return value
    if not isinstance(value, str):
        return None
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _int_of(value: object) -> int:
    """将原始值归一化为整数，非法时返回 0。Args: value。"""
    return value if isinstance(value, int) else 0


def _text_of(value: object) -> str | None:
    """将原始值归一化为文本，非法时返回空。Args: value。"""
    return value if isinstance(value, str) else None
