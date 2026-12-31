"""提供基于单列时间索引早停与同微秒复合主键补扫的台账记录扫描执行器。"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import replace

from lib.db import (
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_str,
)
from platform_server.apps.dataset.crud.store import RecordWindow
from platform_server.apps.dataset.crud.tdengine_record_codec import (
    CompositeBound,
    RecordRowTuple,
    composite_bound,
    passes_composite_bounds,
    scalar_where_clauses,
    scan_window_where,
)

type QueryAllowMissingFn = Callable[[str], Awaitable[list[RecordRowTuple]]]
type _KeyedRow = tuple[int, str, RecordRowTuple]


async def scan_ordered_tuples(
    query_allow_missing: QueryAllowMissingFn,
    *,
    subtable: str,
    columns_sql: str,
    window: RecordWindow,
    wanted: int,
    page_rows: int,
    is_newest_first: bool,
) -> list[RecordRowTuple]:
    """以单列时间索引早停分页扫描元组并精确补齐同微秒复合主键顺序。

    Args: query_allow_missing, subtable, columns_sql, window, wanted,
        page_rows, is_newest_first。
    """
    order_direction = "DESC" if is_newest_first else "ASC"
    found: list[RecordRowTuple] = []
    page_window = window
    while len(found) < wanted:
        remaining = wanted - len(found)
        page_size = min(page_rows, remaining)
        after_bound = composite_bound(page_window.after_key)
        past_bound = composite_bound(page_window.past_key)
        leading = after_bound if is_newest_first else past_bound
        fetch_limit = page_size + (2 if leading is not None else 1)
        where = scan_window_where(page_window)
        raw_rows = await query_allow_missing(
            f"SELECT {columns_sql} FROM {subtable}{where} "  # noqa: S608
            f"ORDER BY ts {order_direction} LIMIT {fetch_limit}"
        )
        if not raw_rows:
            break
        keyed = _key_rows(raw_rows)
        is_truncated = len(keyed) == fetch_limit
        if (
            leading is not None
            and is_truncated
            and keyed[0][0] == leading[0]
            and keyed[-1][0] == leading[0]
        ):
            page_window = await _drain_leading_tie(
                query_allow_missing,
                subtable=subtable,
                columns_sql=columns_sql,
                window=page_window,
                found=found,
                page_size=page_size,
                is_newest_first=is_newest_first,
            )
            await asyncio.sleep(0)
            continue
        candidates = await _resolve_page_candidates(
            query_allow_missing,
            subtable=subtable,
            columns_sql=columns_sql,
            window=page_window,
            keyed=keyed,
            is_truncated=is_truncated,
            page_size=page_size,
        )
        candidates.sort(key=_keyed_sort_key, reverse=is_newest_first)
        take = page_size if is_truncated else remaining
        emitted = candidates[:take]
        found.extend(entry[2] for entry in emitted)
        if not is_truncated or len(found) >= wanted or not emitted:
            break
        page_window = _advance_scan_window(
            page_window, emitted[-1], is_newest_first=is_newest_first
        )
        await asyncio.sleep(0)
    return found


async def _drain_leading_tie(
    query_allow_missing: QueryAllowMissingFn,
    *,
    subtable: str,
    columns_sql: str,
    window: RecordWindow,
    found: list[RecordRowTuple],
    page_size: int,
    is_newest_first: bool,
) -> RecordWindow:
    """在首页全落入同微秒锚点时精确排空剩余同伴并推进窗口。

    Args: query_allow_missing, subtable, columns_sql, window, found,
        page_size, is_newest_first。
    """
    after_bound = composite_bound(window.after_key)
    past_bound = composite_bound(window.past_key)
    leading = after_bound if is_newest_first else past_bound
    if leading is None:
        return window
    operator = "<" if is_newest_first else ">"
    quoted_lead = quote_tdengine_str(leading[1])
    peers = await _fetch_same_ts_peers(
        query_allow_missing,
        subtable=subtable,
        columns_sql=columns_sql,
        window=window,
        ts_us=leading[0],
        row_id_predicate=f"row_id {operator} {quoted_lead}",
    )
    drained = [
        entry
        for entry in peers
        if passes_composite_bounds(entry[0], entry[1], after_bound, past_bound)
    ]
    drained.sort(key=_keyed_sort_key, reverse=is_newest_first)
    emitted = drained[:page_size]
    found.extend(entry[2] for entry in emitted)
    if len(drained) > page_size and emitted:
        return _advance_scan_window(
            window, emitted[-1], is_newest_first=is_newest_first
        )
    anchor_ts = parse_tdengine_timestamp(leading[0])
    if is_newest_first:
        return replace(window, before=anchor_ts, after_key=None)
    return replace(window, after=anchor_ts, past_key=None)


async def _resolve_page_candidates(
    query_allow_missing: QueryAllowMissingFn,
    *,
    subtable: str,
    columns_sql: str,
    window: RecordWindow,
    keyed: list[_KeyedRow],
    is_truncated: bool,
    page_size: int,
) -> list[_KeyedRow]:
    """过滤复合主键边界并在尾微秒被限长截断时补全同微秒同伴行。

    Args: query_allow_missing, subtable, columns_sql, window, keyed,
        is_truncated, page_size。
    """
    after_bound = composite_bound(window.after_key)
    past_bound = composite_bound(window.past_key)
    valid = [
        entry
        for entry in keyed
        if passes_composite_bounds(entry[0], entry[1], after_bound, past_bound)
    ]
    if not is_truncated:
        return valid
    tail_ts_us = keyed[-1][0]
    before_tail = [entry for entry in valid if entry[0] != tail_ts_us]
    if len(before_tail) >= page_size:
        return before_tail
    tail_peers = await _fetch_same_ts_peers(
        query_allow_missing,
        subtable=subtable,
        columns_sql=columns_sql,
        window=window,
        ts_us=tail_ts_us,
    )
    filtered_tail = [
        entry
        for entry in tail_peers
        if passes_composite_bounds(entry[0], entry[1], after_bound, past_bound)
    ]
    return before_tail + filtered_tail


async def _fetch_same_ts_peers(
    query_allow_missing: QueryAllowMissingFn,
    *,
    subtable: str,
    columns_sql: str,
    window: RecordWindow,
    ts_us: int,
    row_id_predicate: str | None = None,
) -> list[_KeyedRow]:
    """按单个微秒时间戳补齐满足标量过滤条件的全部同伴行。

    Args: query_allow_missing, subtable, columns_sql, window, ts_us,
        row_id_predicate。
    """
    conditions = [f"ts = {ts_us}", *scalar_where_clauses(window)]
    if row_id_predicate is not None:
        conditions.append(row_id_predicate)
    rows = await query_allow_missing(
        f"SELECT {columns_sql} FROM {subtable} "  # noqa: S608
        f"WHERE {' AND '.join(conditions)}"
    )
    return _key_rows(rows)


def _key_rows(rows: Sequence[RecordRowTuple]) -> list[_KeyedRow]:
    """为原始行元组附加微秒时间戳与字符串行标识以便高效排序。Args: rows。"""
    return [
        (datetime_to_us(parse_tdengine_timestamp(row[0])), str(row[1]), row)
        for row in rows
    ]


def _keyed_sort_key(entry: _KeyedRow) -> CompositeBound:
    """提取带键记录条目的复合主键排序二元组。Args: entry。"""
    return (entry[0], entry[1])


def _advance_scan_window(
    window: RecordWindow, last_entry: _KeyedRow, *, is_newest_first: bool
) -> RecordWindow:
    """以末条产出行的复合主键推进下一页扫描窗口游标。

    Args: window, last_entry, is_newest_first。
    """
    anchor = (
        parse_tdengine_timestamp(last_entry[2][0]),
        uuid.UUID(last_entry[1]),
    )
    if is_newest_first:
        return replace(window, after_key=anchor)
    return replace(window, past_key=anchor)
