"""定义台账记录查询数据结构与多时序后端记录存储协议。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, runtime_checkable

from sqlalchemy import Select, tuple_

from platform_server.apps.dataset.formula.context import (
    WholeStats as WholeStatsRow,
)
from platform_server.apps.dataset.models import DatasetRecord


@dataclass(frozen=True)
class CollectedRow:
    """表示单次采集聚合生成的待写入记录。"""

    ts: datetime
    row_id: uuid.UUID
    values: dict[str, Any]
    samples: dict[str, int]


@dataclass(frozen=True)
class PickedRow:
    """表示仅包含指定列的记录分层取值。"""

    ts: datetime
    values: dict[str, Any] | None
    overrides: dict[str, Any] | None
    computed: dict[str, Any] | None


@dataclass(frozen=True)
class RecordWindow:
    """定义台账记录扫描的时间与来源过滤边界。"""

    table_id: uuid.UUID
    since: datetime | None = None
    until: datetime | None = None
    after: datetime | None = None
    before: datetime | None = None
    exclude_row_id: uuid.UUID | None = None
    has_overrides: bool = False
    after_key: tuple[datetime, uuid.UUID] | None = None
    past_key: tuple[datetime, uuid.UUID] | None = None
    sources: tuple[str, ...] = ()

    def narrow[S: Select[Any]](self, statement: S) -> S:
        """将扫描边界条件应用到目标查询。

        Args: statement。
        """
        statement = statement.where(DatasetRecord.table_id == self.table_id)
        if self.since is not None:
            statement = statement.where(DatasetRecord.ts >= self.since)
        if self.until is not None:
            statement = statement.where(DatasetRecord.ts <= self.until)
        if self.after is not None:
            statement = statement.where(DatasetRecord.ts > self.after)
        if self.before is not None:
            statement = statement.where(DatasetRecord.ts < self.before)
        if self.exclude_row_id is not None:
            statement = statement.where(
                DatasetRecord.row_id != self.exclude_row_id
            )
        if self.has_overrides:
            statement = statement.where(
                DatasetRecord.overrides_json.isnot(None)
            )
        if self.after_key is not None:
            statement = statement.where(
                tuple_(DatasetRecord.ts, DatasetRecord.row_id) < self.after_key
            )
        if self.past_key is not None:
            statement = statement.where(
                tuple_(DatasetRecord.ts, DatasetRecord.row_id) > self.past_key
            )
        if self.sources:
            statement = statement.where(DatasetRecord.source.in_(self.sources))
        return statement


@runtime_checkable
class DatasetRecordStore(Protocol):
    """台账时序记录全生命周期读写与保留期维护协议。"""

    async def insert_one(self, record: DatasetRecord) -> None:
        """写入新台账记录，目标槽位已占用时抛出槽位冲突异常。Args: record。"""
        ...

    async def save_one(self, record: DatasetRecord) -> None:
        """保存单条台账记录的原位变更。Args: record。"""
        ...

    async def save_many(self, records: Sequence[DatasetRecord]) -> None:
        """批量保存多条台账记录的变更。Args: records。"""
        ...

    async def has_rows(self, table_id: uuid.UUID) -> bool:
        """判断指定台账是否存在记录。Args: table_id。"""
        ...

    async def count_by_table(self, table_id: uuid.UUID) -> int:
        """统计指定台账的记录总数。Args: table_id。"""
        ...

    async def delete_by_table(self, table_id: uuid.UUID) -> int:
        """清空指定台账全部记录并返回删除行数。Args: table_id。"""
        ...

    async def delete_one(self, record: DatasetRecord) -> None:
        """精确删除单条台账记录而不影响同微秒其余记录。Args: record。"""
        ...

    async def get_one(
        self,
        *,
        table_id: uuid.UUID,
        row_id: uuid.UUID,
        ts: datetime | None,
    ) -> DatasetRecord | None:
        """按台账、行标识及可选时间戳读取单条记录。

        Args: table_id, row_id, ts。
        """
        ...

    async def legacy_matches(
        self,
        *,
        table_id: uuid.UUID,
        row_id: uuid.UUID,
        millisecond: datetime | None,
    ) -> Sequence[DatasetRecord]:
        """按行标识与可选毫秒范围查找至多两条候选记录。

        Args: table_id, row_id, millisecond。
        """
        ...

    async def latest(self, table_id: uuid.UUID) -> DatasetRecord | None:
        """读取指定台账最新一条记录。Args: table_id。"""
        ...

    async def latest_by_tables(
        self, table_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, DatasetRecord]:
        """批量读取多张台账各自最新一条记录。Args: table_ids。"""
        ...

    async def scan_newest(
        self, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按窗口倒序扫描至多 limit + 1 条最新记录。Args: window, limit。"""
        ...

    async def scan_newest_picked(
        self,
        *,
        window: RecordWindow,
        keys: Sequence[str],
        limit: int,
    ) -> list[PickedRow]:
        """按窗口倒序抽列扫描至多 limit + 1 条最新记录。

        Args: window, keys, limit。
        """
        ...

    async def scan_oldest(
        self, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按窗口正序扫描至多 limit + 1 条最早记录。Args: window, limit。"""
        ...

    async def has_rows_in(self, window: RecordWindow) -> bool:
        """判断指定窗口内是否存在记录。Args: window。"""
        ...

    async def has_rows_after(
        self,
        *,
        table_id: uuid.UUID,
        ts: datetime,
        exclude_row_id: uuid.UUID | None = None,
    ) -> bool:
        """判断指定时刻之后是否存在其他记录。

        Args: table_id, ts, exclude_row_id。
        """
        ...

    async def has_other_rows(
        self, *, table_id: uuid.UUID, row_id: uuid.UUID
    ) -> bool:
        """判断台账是否存在除指定行以外的其他记录。Args: table_id, row_id。"""
        ...

    async def list_before(
        self, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按时间倒序获取窗口内最靠后的至多 limit 条记录。

        Args: window, limit。
        """
        ...

    async def whole_stats(
        self,
        *,
        table_id: uuid.UUID,
        keys: Sequence[str],
        exclude_row_id: uuid.UUID | None = None,
    ) -> dict[str, WholeStatsRow]:
        """计算指定列在整张台账上的聚合统计底数。

        Args: table_id, keys, exclude_row_id。
        """
        ...

    async def upsert_collected(
        self,
        *,
        table_id: uuid.UUID,
        rows: Sequence[CollectedRow],
        manual_keys: Sequence[str],
    ) -> None:
        """幂等写入采集聚合记录并保留既有人工列、修正层与公式结果。

        Args: table_id, rows, manual_keys。
        """
        ...

    async def oldest_ts(self, table_id: uuid.UUID) -> datetime | None:
        """获取指定台账最早一条记录的时间戳。Args: table_id。"""
        ...

    async def delete_window(
        self,
        *,
        table_id: uuid.UUID,
        from_ts: datetime,
        to_ts: datetime,
    ) -> int:
        """删除指定台账在左闭右开时间窗内的记录并返回删除行数。

        Args: table_id, from_ts, to_ts。
        """
        ...

    async def chunks_in_span(
        self, *, since: datetime, until: datetime
    ) -> list[str]:
        """获取指定时间跨度内需回收索引的分块名称列表。Args: since, until。"""
        ...

    async def reindex_chunk(self, name: str) -> None:
        """执行指定分块的索引回收维护。Args: name。"""
        ...
