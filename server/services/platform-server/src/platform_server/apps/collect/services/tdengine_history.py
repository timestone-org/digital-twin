"""提供基于 TDengine 超级表与子表直查的点位历史结构化只读数据源。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from lib.db import (
    AsyncTdengineClient,
    TdengineError,
    datetime_to_us,
    quote_tdengine_ident,
)
from lib.logging import get_logger
from lib.utils.timeutils import to_utc
from platform_server.apps.collect.crud import (
    HistoryCursor,
    HistoryWindow,
    PointRef,
)
from platform_server.apps.collect.errors import HistoryUnavailable
from platform_server.apps.collect.services.tdengine_buckets import (
    BucketAccumulator,
    plan_bucket_slices,
)
from platform_server.apps.collect.services.tdengine_history_agg import (
    SUBTABLE_CHUNK_SIZE,
    aggregate_buckets_native,
    collect_numeric_ends,
    collect_slice_buckets,
    read_multi_range,
    read_report_months,
    read_single_range,
)
from platform_server.apps.collect.services.tdengine_history_codec import (
    COLLECT_AGG_EXPRS,
    REPORT_BUCKET_WIDTHS,
    STABLE_SQL,
    PointIdentity,
    RowTuple,
    chunk_targets,
    collect_bucket_value,
    decode_sample_tuple,
    grid_cell_row,
    quoted_subtable_filter,
    report_bucket_row,
    resolve_previous_ends,
    unique_targets,
)
from timeseries import point_subtable_name

_logger = get_logger("platform.collect.tdengine_history")


class TdengineHistorySource:
    """面向 TDengine 归档超级表的结构化只读点位历史数据源。"""

    def __init__(self, client: AsyncTdengineClient) -> None:
        """初始化 TDengine 历史数据源。Args: client。"""
        self._client = client

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """拒绝非结构化方言 SQL 透传并显式提示使用结构化只读接口。

        Args: sql, params。
        """
        del sql, params
        raise HistoryUnavailable("历史数据暂时读不了，请稍后重试")

    async def read_latest(self, point: PointRef) -> dict[str, object] | None:
        """直查单点子表最新行，子表尚不存在或无样本时返回空。Args: point。"""
        subtable = quote_tdengine_ident(
            point_subtable_name(point.source_id, point.point_code)
        )
        sql = (
            "SELECT LAST_ROW(ts, value_num, value_text, quality) "  # noqa: S608
            f"FROM {subtable}"
        )
        rows = await self._query_rows(sql, allow_missing_table=True)
        if not rows:
            return None
        return decode_sample_tuple(rows[0], point.source_id, point.point_code)

    async def read_latest_many(
        self, points: Sequence[PointRef]
    ) -> dict[PointIdentity, dict[str, object]]:
        """批量读取多个点位的最新归档样本，单点直查子表、多点单次超级表分区查。

        Args: points。
        """
        targets = unique_targets(
            [(point.source_id, point.point_code) for point in points]
        )
        if not targets:
            return {}
        if len(targets) == 1:
            target = targets[0]
            latest = await self.read_latest(
                PointRef(target.source_id, target.point_code)
            )
            return (
                {}
                if latest is None
                else {(target.source_id, target.point_code): latest}
            )
        found: dict[PointIdentity, dict[str, object]] = {}
        for chunk in chunk_targets(targets, SUBTABLE_CHUNK_SIZE):
            by_subtable = {item.subtable: item for item in chunk}
            sql = (
                "SELECT tbname, LAST_ROW(ts, value_num, value_text, quality) "  # noqa: S608
                f"FROM {STABLE_SQL} "
                f"WHERE tbname IN ({quoted_subtable_filter(chunk)}) "
                "PARTITION BY tbname"
            )
            for row in await self._query_rows(sql):
                target = by_subtable.get(str(row[0]))
                if target is not None:
                    found[(target.source_id, target.point_code)] = (
                        decode_sample_tuple(
                            row, target.source_id, target.point_code, offset=1
                        )
                    )
        return found

    async def read_range(
        self, window: HistoryWindow, cursor: HistoryCursor | None
    ) -> list[dict[str, object]]:
        """按时间区间与键集游标分页读取原始样本，单点直查子表跳过超级表路由。

        Args: window, cursor。
        """
        targets = unique_targets(
            [(point.source_id, point.point_code) for point in window.points]
        )
        if not targets or window.row_limit <= 0:
            return []
        start_us = datetime_to_us(window.range_start)
        end_us = datetime_to_us(window.range_end)
        if end_us <= start_us:
            return []
        if len(targets) == 1:
            return await read_single_range(
                self._query_rows,
                targets[0],
                start_us,
                end_us,
                cursor,
                window.row_limit,
            )
        return await read_multi_range(
            self._query_rows,
            targets,
            start_us,
            end_us,
            cursor,
            window.row_limit,
        )

    async def aggregate_buckets(
        self,
        window: HistoryWindow,
        *,
        aggregate: str,
        interval: timedelta,
        timezone: str,
    ) -> list[dict[str, object]]:
        """按时间桶宽度与业务时区执行采集历史分桶聚合。

        Args: window, aggregate, interval, timezone。
        """
        if aggregate not in COLLECT_AGG_EXPRS:
            raise ValueError(f"不支持的聚合口径：{aggregate}")
        targets = unique_targets(
            [(point.source_id, point.point_code) for point in window.points]
        )
        if not targets or window.row_limit <= 0:
            return []
        zone = ZoneInfo(timezone)
        slices = plan_bucket_slices(
            window.range_start,
            window.range_end,
            interval,
            zone,
            mode="timescale_tz",
        )
        if not slices:
            return []
        if len(slices) == 1 and slices[0].is_native:
            return await aggregate_buckets_native(
                self._query_rows,
                targets,
                slices[0],
                aggregate=aggregate,
                interval=interval,
                row_limit=window.row_limit,
            )
        accumulators = await collect_slice_buckets(
            self._query_rows,
            targets,
            slices,
            interval=interval,
            zone=zone,
            mode="timescale_tz",
        )
        ordered = _sorted_accumulators(accumulators)[: window.row_limit]
        return [
            {
                "source_id": source_id,
                "point_code": point_code,
                "bucket_start": bucket_start,
                "bucket_value": collect_bucket_value(aggregate, acc),
                "sample_count": acc.num_count,
            }
            for bucket_start, _source_text, point_code, source_id, acc in (
                ordered
            )
        ]

    async def aggregate_grid_cells(
        self,
        *,
        points: Sequence[PointIdentity],
        aggs: Sequence[str],
        starts: tuple[datetime, ...],
        interval: timedelta,
        timezone: str,
        range_start: datetime,
        range_end: datetime,
    ) -> list[dict[str, object]]:
        """按台账桶网格执行多点位八档聚合，保留文本回退与计数口径。

        Args: points, aggs, starts, interval, timezone, range_start, range_end。
        """
        targets = unique_targets(points)
        if not targets or not starts:
            return []
        zone = ZoneInfo(timezone)
        slices = plan_bucket_slices(
            range_start, range_end, interval, zone, mode="wall_grid"
        )
        if not slices:
            return []
        target_starts = frozenset(to_utc(moment) for moment in starts)
        accumulators = await collect_slice_buckets(
            self._query_rows,
            targets,
            slices,
            interval=interval,
            zone=zone,
            mode="wall_grid",
        )
        ordered = [
            entry
            for entry in _sorted_accumulators(accumulators)
            if entry[0] in target_starts
        ]
        return [
            grid_cell_row(source_id, point_code, bucket_start, aggs, acc)
            for bucket_start, _source_text, point_code, source_id, acc in (
                ordered
            )
        ]

    async def read_previous_bucket_ends(
        self,
        *,
        points: Sequence[PointIdentity],
        starts: tuple[datetime, ...],
        interval: timedelta,
        timezone: str,
        lookback_span: timedelta,
        range_start: datetime,
        range_end: datetime,
    ) -> list[dict[str, object]]:
        """计算各目标桶在回看窗口内最近非空数值前驱桶的末值。

        Args: points, starts, interval, timezone, lookback_span, range_start,
            range_end。
        """
        targets = unique_targets(points)
        if not targets or not starts:
            return []
        zone = ZoneInfo(timezone)
        slices = plan_bucket_slices(
            range_start, range_end, interval, zone, mode="wall_grid"
        )
        if not slices:
            return []
        normalized = tuple(to_utc(moment) for moment in starts)
        ends = await collect_numeric_ends(
            self._query_rows, targets, slices, interval=interval, zone=zone
        )
        return resolve_previous_ends(
            ends,
            target_starts=frozenset(normalized),
            lookback_start=normalized[0] - lookback_span,
            context_end=normalized[-1],
            lookback_span=lookback_span,
        )

    async def read_report_archive(
        self,
        *,
        pairs: Sequence[PointIdentity],
        bucket: str,
        agg: str,
        since: datetime,
        until: datetime,
        timezone: str,
        row_limit: int,
    ) -> list[dict[str, object]]:
        """按报告时间粒度（原始、分、时、日、自然月）读取归档历史结果。

        Args: pairs, bucket, agg, since, until, timezone, row_limit。
        """
        targets = unique_targets(pairs)
        if not targets or row_limit <= 0:
            return []
        if bucket == "raw":
            raw_rows = await self.read_range(
                HistoryWindow(
                    points=tuple(
                        PointRef(item.source_id, item.point_code)
                        for item in targets
                    ),
                    range_start=to_utc(since),
                    range_end=to_utc(until),
                    row_limit=row_limit,
                ),
                None,
            )
            return [
                {
                    "bucket_ts": row["ts"],
                    "source_id": row["source_id"],
                    "point_code": row["point_code"],
                    "value_num": row["value_num"],
                    "value_text": row["value_text"],
                }
                for row in raw_rows
            ]
        zone = ZoneInfo(timezone)
        if bucket == "month":
            return await read_report_months(
                self._query_rows,
                targets,
                agg=agg,
                since=since,
                until=until,
                zone=zone,
                row_limit=row_limit,
            )
        interval = REPORT_BUCKET_WIDTHS.get(bucket)
        if interval is None:
            raise ValueError(f"不支持的报告归档粒度：{bucket}")
        slices = plan_bucket_slices(
            since, until, interval, zone, mode="timescale_tz"
        )
        if not slices:
            return []
        accumulators = await collect_slice_buckets(
            self._query_rows,
            targets,
            slices,
            interval=interval,
            zone=zone,
            mode="timescale_tz",
        )
        ordered = _sorted_accumulators(accumulators)[:row_limit]
        return [
            report_bucket_row(source_id, point_code, bucket_start, agg, acc)
            for bucket_start, _source_text, point_code, source_id, acc in (
                ordered
            )
        ]

    async def _query_rows(
        self, sql: str, *, allow_missing_table: bool = False
    ) -> list[RowTuple]:
        """执行 TDengine 只读元组查询并统一转换驱动异常为业务不可用错误。

        Args: sql, allow_missing_table。
        """
        try:
            _columns, rows = await self._client.query_rows(sql)
            return rows
        except TdengineError as error:
            if allow_missing_table and error.is_table_not_found:
                return []
            _logger.error(
                "tdengine_history_query_failed",
                "TDengine 点位历史查询失败",
                error_kind=error.kind.value,
                vendor_code=error.vendor_code,
            )
            raise HistoryUnavailable(
                "历史数据暂时读不了，请稍后重试"
            ) from error


def _sorted_accumulators(
    accumulators: Mapping[tuple[uuid.UUID, str, datetime], BucketAccumulator],
) -> list[tuple[datetime, str, str, uuid.UUID, BucketAccumulator]]:
    """按桶时刻、数据源与点位编码对桶累加器执行确定性升序排列。

    Args: accumulators。
    """
    ordered = [
        (bucket_start, str(source_id), point_code, source_id, acc)
        for (source_id, point_code, bucket_start), acc in accumulators.items()
    ]
    ordered.sort(key=_accumulator_sort_key)
    return ordered


def _accumulator_sort_key(
    entry: tuple[datetime, str, str, uuid.UUID, BucketAccumulator],
) -> tuple[datetime, str, str]:
    """提取桶累加器排序条目的时间戳与点位标识三元组。Args: entry。"""
    return (entry[0], entry[1], entry[2])
