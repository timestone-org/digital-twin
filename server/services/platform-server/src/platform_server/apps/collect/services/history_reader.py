"""定义面向多时序引擎的点位历史结构化只读查询协议。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Protocol, runtime_checkable

from platform_server.apps.collect.crud import (
    HistoryCursor,
    HistoryWindow,
    PointRef,
)


@runtime_checkable
class StructuredHistoryReader(Protocol):
    """点位历史的结构化只读查询协议，供各消费方绕过方言 SQL 差异。"""

    async def read_range(
        self, window: HistoryWindow, cursor: HistoryCursor | None
    ) -> list[dict[str, object]]:
        """按时间区间与键集游标分页读取原始历史样本。

        Args: window, cursor。
        """
        ...

    async def read_latest(self, point: PointRef) -> dict[str, object] | None:
        """读取单个点位最近一条归档样本，无数据时返回空。

        Args: point。
        """
        ...

    async def read_latest_many(
        self, points: Sequence[PointRef]
    ) -> dict[tuple[uuid.UUID, str], dict[str, object]]:
        """批量读取多个点位的最近一条归档样本映射。

        Args: points。
        """
        ...

    async def aggregate_buckets(
        self,
        window: HistoryWindow,
        *,
        aggregate: str,
        interval: timedelta,
        timezone: str,
    ) -> list[dict[str, object]]:
        """按指定时间桶宽度与业务时区执行单口径聚合查询。

        Args: window, aggregate, interval, timezone。
        """
        ...

    async def aggregate_grid_cells(
        self,
        *,
        points: Sequence[tuple[uuid.UUID, str]],
        aggs: Sequence[str],
        starts: tuple[datetime, ...],
        interval: timedelta,
        timezone: str,
        range_start: datetime,
        range_end: datetime,
    ) -> list[dict[str, object]]:
        """按台账目标桶网格计算多点位多口径聚合结果。

        Args: points, aggs, starts, interval, timezone, range_start, range_end。
        """
        ...

    async def read_previous_bucket_ends(
        self,
        *,
        points: Sequence[tuple[uuid.UUID, str]],
        starts: tuple[datetime, ...],
        interval: timedelta,
        timezone: str,
        lookback_span: timedelta,
        range_start: datetime,
        range_end: datetime,
    ) -> list[dict[str, object]]:
        """读取各目标桶在回看窗口内的前驱非空数值桶末值。

        Args: points, starts, interval, timezone, lookback_span, range_start,
            range_end。
        """
        ...

    async def read_report_archive(
        self,
        *,
        pairs: Sequence[tuple[uuid.UUID, str]],
        bucket: str,
        agg: str,
        since: datetime,
        until: datetime,
        timezone: str,
        row_limit: int,
    ) -> list[dict[str, object]]:
        """按报告时间粒度与聚合口径读取归档历史数据。

        Args: pairs, bucket, agg, since, until, timezone, row_limit。
        """
        ...
