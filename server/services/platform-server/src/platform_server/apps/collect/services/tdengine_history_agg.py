"""提供 TDengine 点位历史分桶聚合、夏令时样本归并与自然月并发查询执行器。"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from lib.db import (
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
)
from platform_server.apps.collect.crud import HistoryCursor
from platform_server.apps.collect.services.tdengine_buckets import (
    BucketAccumulator,
    BucketMode,
    BucketSlice,
    MonthSlice,
    align_bucket,
    month_slices,
    native_interval_clause,
)
from platform_server.apps.collect.services.tdengine_history_codec import (
    COLLECT_AGG_EXPRS,
    FULL_AGG_SELECT,
    STABLE_SQL,
    PointIdentity,
    PointTarget,
    RowTuple,
    accumulator_from_tuple,
    as_float,
    as_int,
    as_text,
    chunk_targets,
    decode_month_tuple,
    decode_sample_tuple,
    decode_super_sample_tuple,
    multi_cursor_clause,
    quoted_subtable_filter,
    report_month_select,
)

SUBTABLE_CHUNK_SIZE = 500  # 单次超级表查询最大子表分片数
DIRTY_SCAN_PAGE_ROWS = 10_000  # 夏令时跳变边界样本分页扫描行数
MONTH_QUERY_CONCURRENCY = 4  # 自然月分片并发查询上限

type QueryRowsFn = Callable[..., Awaitable[list[RowTuple]]]
type _RankedMonthRow = tuple[datetime, str, str, dict[str, object]]


async def read_single_range(
    query_rows: QueryRowsFn,
    target: PointTarget,
    start_us: int,
    end_us: int,
    cursor: HistoryCursor | None,
    row_limit: int,
) -> list[dict[str, object]]:
    """直查单张点位子表的有序时间窗口样本。

    Args: query_rows, target, start_us, end_us, cursor, row_limit。
    """
    conditions = [f"ts >= {start_us}", f"ts < {end_us}"]
    if cursor is not None:
        anchor_us = datetime_to_us(cursor.ts)
        point_pair = (target.source_id_text, target.point_code)
        cursor_pair = (cursor.source_id, cursor.point_code)
        operator = ">=" if point_pair > cursor_pair else ">"
        conditions.append(f"ts {operator} {anchor_us}")
    subtable = quote_tdengine_ident(target.subtable)
    sql = (
        "SELECT ts, value_num, value_text, quality "  # noqa: S608
        f"FROM {subtable} "
        f"WHERE {' AND '.join(conditions)} "
        f"ORDER BY ts ASC LIMIT {row_limit}"
    )
    rows = await query_rows(sql, allow_missing_table=True)
    source_id = target.source_id
    point_code = target.point_code
    return [decode_sample_tuple(row, source_id, point_code) for row in rows]


async def read_multi_range(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    start_us: int,
    end_us: int,
    cursor: HistoryCursor | None,
    row_limit: int,
) -> list[dict[str, object]]:
    """通过超级表批量扫描多个点位的有序时间窗口样本。

    Args: query_rows, targets, start_us, end_us, cursor, row_limit。
    """
    cursor_sql = multi_cursor_clause(cursor) if cursor is not None else ""
    chunks = chunk_targets(targets, SUBTABLE_CHUNK_SIZE)
    source_cache = {
        target.source_id_text: target.source_id for target in targets
    }
    if len(chunks) == 1:
        rows = await _query_multi_range_chunk(
            query_rows, chunks[0], start_us, end_us, cursor_sql, row_limit
        )
        return [decode_super_sample_tuple(row, source_cache) for row in rows]
    ranked: list[tuple[datetime, str, str, dict[str, object]]] = []
    for chunk in chunks:
        rows = await _query_multi_range_chunk(
            query_rows, chunk, start_us, end_us, cursor_sql, row_limit
        )
        for row in rows:
            decoded = decode_super_sample_tuple(row, source_cache)
            moment = parse_tdengine_timestamp(decoded["ts"])
            ranked.append((moment, str(row[0]), str(row[1]), decoded))
    ranked.sort(key=_sort_ranked_row)
    return [entry[3] for entry in ranked[:row_limit]]


async def _query_multi_range_chunk(
    query_rows: QueryRowsFn,
    chunk: Sequence[PointTarget],
    start_us: int,
    end_us: int,
    cursor_sql: str,
    row_limit: int,
) -> list[RowTuple]:
    """查询单个子表分片的有序原始样本元组。

    Args: query_rows, chunk, start_us, end_us, cursor_sql, row_limit。
    """
    conditions = [
        f"tbname IN ({quoted_subtable_filter(chunk)})",
        f"ts >= {start_us}",
        f"ts < {end_us}",
    ]
    if cursor_sql:
        conditions.append(cursor_sql)
    sql = (
        "SELECT source_id, point_code, ts, value_num, "  # noqa: S608
        "value_text, quality "
        f"FROM {STABLE_SQL} "
        f"WHERE {' AND '.join(conditions)} "
        "ORDER BY ts ASC, source_id ASC, point_code ASC "
        f"LIMIT {row_limit}"
    )
    return await query_rows(sql)


async def aggregate_buckets_native(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    bucket_slice: BucketSlice,
    *,
    aggregate: str,
    interval: timedelta,
    row_limit: int,
) -> list[dict[str, object]]:
    """在固定偏移单段场景下直接下推单口径原生 INTERVAL 聚合。

    Args: query_rows, targets, bucket_slice, aggregate, interval, row_limit。
    """
    start_us = datetime_to_us(bucket_slice.since)
    end_us = datetime_to_us(bucket_slice.until)
    interval_sql = native_interval_clause(interval, bucket_slice.offset)
    agg_expr = COLLECT_AGG_EXPRS[aggregate]
    if len(targets) == 1:
        target = targets[0]
        subtable = quote_tdengine_ident(target.subtable)
        sql = (
            f"SELECT _WSTART AS bucket_start, {agg_expr} AS bucket_value, "  # noqa: S608
            "COUNT(value_num) AS sample_count "
            f"FROM {subtable} "
            f"WHERE ts >= {start_us} AND ts < {end_us} "
            f"{interval_sql} ORDER BY bucket_start ASC LIMIT {row_limit}"
        )
        rows = await query_rows(sql, allow_missing_table=True)
        return [
            {
                "source_id": target.source_id,
                "point_code": target.point_code,
                "bucket_start": parse_tdengine_timestamp(row[0]),
                "bucket_value": as_float(row[1]),
                "sample_count": as_int(row[2]),
            }
            for row in rows
        ]
    ranked: list[tuple[datetime, str, str, uuid.UUID, float | None, int]] = []
    for chunk in chunk_targets(targets, SUBTABLE_CHUNK_SIZE):
        by_subtable = {item.subtable: item for item in chunk}
        sql = (
            "SELECT tbname, _WSTART AS bucket_start, "  # noqa: S608
            f"{agg_expr} AS bucket_value, "
            "COUNT(value_num) AS sample_count "
            f"FROM {STABLE_SQL} "
            f"WHERE tbname IN ({quoted_subtable_filter(chunk)}) "
            f"AND ts >= {start_us} AND ts < {end_us} "
            f"PARTITION BY tbname {interval_sql}"
        )
        for row in await query_rows(sql):
            target = by_subtable.get(str(row[0]))
            if target is not None:
                ranked.append(
                    (
                        parse_tdengine_timestamp(row[1]),
                        target.source_id_text,
                        target.point_code,
                        target.source_id,
                        as_float(row[2]),
                        as_int(row[3]),
                    )
                )
    ranked.sort(key=_sort_native_bucket)
    return [_format_native_bucket(entry) for entry in ranked[:row_limit]]


def _format_native_bucket(
    entry: tuple[datetime, str, str, uuid.UUID, float | None, int],
) -> dict[str, object]:
    """将原生聚合排序元组转换为对外分桶字典。Args: entry。"""
    return {
        "source_id": entry[3],
        "point_code": entry[2],
        "bucket_start": entry[0],
        "bucket_value": entry[4],
        "sample_count": entry[5],
    }


async def collect_slice_buckets(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    slices: Sequence[BucketSlice],
    *,
    interval: timedelta,
    zone: ZoneInfo,
    mode: BucketMode = "wall_grid",
) -> dict[tuple[uuid.UUID, str, datetime], BucketAccumulator]:
    """按时间顺序执行各原生下推与边界样本片段并归并八档累加器。

    Args: query_rows, targets, slices, interval, zone, mode。
    """
    merged: dict[tuple[uuid.UUID, str, datetime], BucketAccumulator] = {}
    for current in slices:
        partial = (
            await _query_native_accumulators(
                query_rows, targets, current, interval=interval
            )
            if current.is_native
            else await _scan_dirty_accumulators(
                query_rows,
                targets,
                current,
                interval=interval,
                zone=zone,
                mode=mode,
            )
        )
        for key, acc in partial.items():
            existing = merged.get(key)
            if existing is None:
                merged[key] = acc
            else:
                existing.merge_ordered(acc)
    return merged


async def _query_native_accumulators(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    bucket_slice: BucketSlice,
    *,
    interval: timedelta,
) -> dict[tuple[uuid.UUID, str, datetime], BucketAccumulator]:
    """在恒定偏移片段上原生下推全量八档幺半群聚合查询。

    Args: query_rows, targets, bucket_slice, interval。
    """
    start_us = datetime_to_us(bucket_slice.since)
    end_us = datetime_to_us(bucket_slice.until)
    interval_sql = native_interval_clause(interval, bucket_slice.offset)
    found: dict[tuple[uuid.UUID, str, datetime], BucketAccumulator] = {}
    if len(targets) == 1:
        target = targets[0]
        subtable = quote_tdengine_ident(target.subtable)
        sql = (
            f"SELECT _WSTART AS bucket_start, {FULL_AGG_SELECT} "  # noqa: S608
            f"FROM {subtable} "
            f"WHERE ts >= {start_us} AND ts < {end_us} {interval_sql}"
        )
        for row in await query_rows(sql, allow_missing_table=True):
            bucket_ts = parse_tdengine_timestamp(row[0])
            found[(target.source_id, target.point_code, bucket_ts)] = (
                accumulator_from_tuple(row, offset=1)
            )
        return found
    for chunk in chunk_targets(targets, SUBTABLE_CHUNK_SIZE):
        by_subtable = {item.subtable: item for item in chunk}
        sql = (
            f"SELECT tbname, _WSTART AS bucket_start, {FULL_AGG_SELECT} "  # noqa: S608
            f"FROM {STABLE_SQL} "
            f"WHERE tbname IN ({quoted_subtable_filter(chunk)}) "
            f"AND ts >= {start_us} AND ts < {end_us} "
            f"PARTITION BY tbname {interval_sql}"
        )
        for row in await query_rows(sql):
            target = by_subtable.get(str(row[0]))
            if target is not None:
                bucket_ts = parse_tdengine_timestamp(row[1])
                found[(target.source_id, target.point_code, bucket_ts)] = (
                    accumulator_from_tuple(row, offset=2)
                )
    return found


async def _scan_dirty_accumulators(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    bucket_slice: BucketSlice,
    *,
    interval: timedelta,
    zone: ZoneInfo,
    mode: BucketMode = "wall_grid",
) -> dict[tuple[uuid.UUID, str, datetime], BucketAccumulator]:
    """分页扫描夏令时跳变邻域样本并按指定分桶语义归并累加器。

    Args: query_rows, targets, bucket_slice, interval, zone, mode。
    """
    found: dict[tuple[uuid.UUID, str, datetime], BucketAccumulator] = {}
    start_us = datetime_to_us(bucket_slice.since)
    end_us = datetime_to_us(bucket_slice.until)
    cursor: HistoryCursor | None = None
    while True:
        page = (
            await read_single_range(
                query_rows,
                targets[0],
                start_us,
                end_us,
                cursor,
                DIRTY_SCAN_PAGE_ROWS,
            )
            if len(targets) == 1
            else await read_multi_range(
                query_rows,
                targets,
                start_us,
                end_us,
                cursor,
                DIRTY_SCAN_PAGE_ROWS,
            )
        )
        for row in page:
            raw_source = row["source_id"]
            source_id = (
                raw_source
                if isinstance(raw_source, uuid.UUID)
                else uuid.UUID(str(raw_source))
            )
            point_code = str(row["point_code"])
            bucket_ts = align_bucket(
                parse_tdengine_timestamp(row["ts"]),
                interval,
                zone,
                mode=mode,
            )
            key = (source_id, point_code, bucket_ts)
            acc = found.setdefault(key, BucketAccumulator())
            acc.fold_sample(
                as_float(row.get("value_num")), as_text(row.get("value_text"))
            )
        if len(page) < DIRTY_SCAN_PAGE_ROWS:
            break
        last = page[-1]
        cursor = HistoryCursor(
            ts=parse_tdengine_timestamp(last["ts"]),
            source_id=str(last["source_id"]),
            point_code=str(last["point_code"]),
        )
    return found


async def collect_numeric_ends(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    slices: Sequence[BucketSlice],
    *,
    interval: timedelta,
    zone: ZoneInfo,
) -> dict[PointIdentity, dict[datetime, float]]:
    """在有序时间片段上计算各点位每个非空数值桶的末值。

    Args: query_rows, targets, slices, interval, zone。
    """
    found: dict[PointIdentity, dict[datetime, float]] = {}
    for current in slices:
        if current.is_native:
            partial = await _query_native_last_num(
                query_rows, targets, current, interval=interval
            )
            for pair, series in partial.items():
                found.setdefault(pair, {}).update(series)
            continue
        dirty = await _scan_dirty_accumulators(
            query_rows,
            targets,
            current,
            interval=interval,
            zone=zone,
            mode="wall_grid",
        )
        for (source_id, point_code, bucket_ts), acc in dirty.items():
            if acc.last_num is not None:
                found.setdefault((source_id, point_code), {})[
                    bucket_ts
                ] = acc.last_num
    return found


async def _query_native_last_num(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    bucket_slice: BucketSlice,
    *,
    interval: timedelta,
) -> dict[PointIdentity, dict[datetime, float]]:
    """在恒定偏移片段上仅下推非空数值的 LAST(value_num) 分桶查询。

    Args: query_rows, targets, bucket_slice, interval。
    """
    start_us = datetime_to_us(bucket_slice.since)
    end_us = datetime_to_us(bucket_slice.until)
    interval_sql = native_interval_clause(interval, bucket_slice.offset)
    found: dict[PointIdentity, dict[datetime, float]] = {}
    if len(targets) == 1:
        target = targets[0]
        subtable = quote_tdengine_ident(target.subtable)
        sql = (
            "SELECT _WSTART AS bucket_start, LAST(value_num) AS last_num "  # noqa: S608
            f"FROM {subtable} "
            f"WHERE ts >= {start_us} AND ts < {end_us} "
            f"AND value_num IS NOT NULL {interval_sql}"
        )
        for row in await query_rows(sql, allow_missing_table=True):
            value = as_float(row[1])
            if value is not None:
                bucket_ts = parse_tdengine_timestamp(row[0])
                found.setdefault((target.source_id, target.point_code), {})[
                    bucket_ts
                ] = value
        return found
    for chunk in chunk_targets(targets, SUBTABLE_CHUNK_SIZE):
        by_subtable = {item.subtable: item for item in chunk}
        sql = (
            "SELECT tbname, _WSTART AS bucket_start, "  # noqa: S608
            "LAST(value_num) AS last_num "
            f"FROM {STABLE_SQL} "
            f"WHERE tbname IN ({quoted_subtable_filter(chunk)}) "
            f"AND ts >= {start_us} AND ts < {end_us} "
            f"AND value_num IS NOT NULL PARTITION BY tbname {interval_sql}"
        )
        for row in await query_rows(sql):
            target = by_subtable.get(str(row[0]))
            value = as_float(row[2])
            if target is not None and value is not None:
                bucket_ts = parse_tdengine_timestamp(row[1])
                found.setdefault((target.source_id, target.point_code), {})[
                    bucket_ts
                ] = value
    return found


async def read_report_months(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    *,
    agg: str,
    since: datetime,
    until: datetime,
    zone: ZoneInfo,
    row_limit: int,
) -> list[dict[str, object]]:
    """按业务时区自然月界并行下推各月聚合查询并合并排序截断。

    Args: query_rows, targets, agg, since, until, zone, row_limit。
    """
    slices = month_slices(since, until, zone)
    if not slices:
        return []
    gate = asyncio.Semaphore(MONTH_QUERY_CONCURRENCY)

    async def run_one(month_slice: MonthSlice) -> list[_RankedMonthRow]:
        """在并发上限内执行单个月份切片的归档聚合。Args: month_slice。"""
        async with gate:
            return await _query_month_slice(
                query_rows, targets, month_slice, agg
            )

    batches = await asyncio.gather(*(run_one(item) for item in slices))
    ranked = [entry for batch in batches for entry in batch]
    ranked.sort(key=_sort_ranked_row)
    return [entry[3] for entry in ranked[:row_limit]]


async def _query_month_slice(
    query_rows: QueryRowsFn,
    targets: Sequence[PointTarget],
    month_slice: MonthSlice,
    agg: str,
) -> list[_RankedMonthRow]:
    """下推单个自然月切片的整片聚合查询并过滤空桶。

    Args: query_rows, targets, month_slice, agg。
    """
    start_us = datetime_to_us(month_slice.since)
    end_us = datetime_to_us(month_slice.until)
    select_expr = report_month_select(agg)
    if len(targets) == 1:
        target = targets[0]
        subtable = quote_tdengine_ident(target.subtable)
        sql = (
            f"SELECT COUNT(*) AS total_count, {select_expr} "  # noqa: S608
            f"FROM {subtable} "
            f"WHERE ts >= {start_us} AND ts < {end_us}"
        )
        rows = await query_rows(sql, allow_missing_table=True)
        if not rows or as_int(rows[0][0]) <= 0:
            return []
        return [
            decode_month_tuple(
                rows[0], target, month_slice.bucket_ts, agg, offset=1
            )
        ]
    found: list[_RankedMonthRow] = []
    for chunk in chunk_targets(targets, SUBTABLE_CHUNK_SIZE):
        by_subtable = {item.subtable: item for item in chunk}
        sql = (
            f"SELECT tbname, COUNT(*) AS total_count, {select_expr} "  # noqa: S608
            f"FROM {STABLE_SQL} "
            f"WHERE tbname IN ({quoted_subtable_filter(chunk)}) "
            f"AND ts >= {start_us} AND ts < {end_us} PARTITION BY tbname"
        )
        for row in await query_rows(sql):
            target = by_subtable.get(str(row[0]))
            if target is not None and as_int(row[1]) > 0:
                found.append(
                    decode_month_tuple(
                        row, target, month_slice.bucket_ts, agg, offset=2
                    )
                )
    return found


def _sort_ranked_row(
    entry: tuple[datetime, str, str, dict[str, object]],
) -> tuple[datetime, str, str]:
    """提取带排序前置键元组的比较三元组。Args: entry。"""
    return (entry[0], entry[1], entry[2])


def _sort_native_bucket(
    entry: tuple[datetime, str, str, uuid.UUID, float | None, int],
) -> tuple[datetime, str, str]:
    """提取原生聚合行元组的排序比较三元组。Args: entry。"""
    return (entry[0], entry[1], entry[2])
