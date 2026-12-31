"""提供基于 TDengine 单列顺序流式分页与可变累加器的台账整列统计能力。"""

from __future__ import annotations

import asyncio
import math
import uuid
from collections.abc import Mapping, Sequence
from decimal import Context, Decimal, localcontext
from typing import cast

from lib.db import (
    AsyncTdengineClient,
    TdengineError,
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
    quote_tdengine_str,
)
from platform_server.apps.dataset.crud.tdengine_payload import (
    decode_payload_layers,
)
from platform_server.apps.dataset.formula.context import WholeStats
from timeseries import dataset_subtable_name

WHOLE_STATS_PAGE_ROWS = 10_000  # 整列统计单页顺序扫描行数
_OVERRIDE_VALUE_KEY = "v"  # 人工修正条目中的数值键
_AGGREGATE_PRECISION = 660  # 整列十进制聚合精度位数
_WHOLE_STATS_CONTEXT = Context(
    prec=_AGGREGATE_PRECISION
)  # 整列统计共享精度上下文
_EXACT_FLOAT_INT_LIMIT = 1 << 53  # IEEE-754 双精度精确整数上界
_DECIMAL_ZERO = Decimal(0)  # 布尔假值对应十进制常量
_DECIMAL_ONE = Decimal(1)  # 布尔真值对应十进制常量

type _RawStatsRow = tuple[object, ...]


class _ColumnAccumulator:
    """在共享高精度上下文内可变累积单列整列统计底数。"""

    __slots__ = (
        "count",
        "maximum",
        "minimum",
        "non_numeric_count",
        "total",
    )

    def __init__(self) -> None:
        """初始化空列统计累加器。"""
        self.minimum: float | None = None
        self.maximum: float | None = None
        self.total: Decimal | None = None
        self.count: int = 0
        self.non_numeric_count: int = 0

    def fold(self, value: object) -> None:
        """按公式整列聚合值语义将单格取值并入累加器。Args: value。"""
        if value is None:
            return
        value_type = type(value)
        if value_type is float:
            float_value = cast("float", value)
            if math.isfinite(float_value):
                self._add_number(float_value, Decimal(str(float_value)))
            return
        if value_type is int:
            self._fold_int(cast("int", value))
            return
        self._fold_other(value)

    def to_whole_stats(self) -> WholeStats:
        """将当前可变累加结果固化为标准 WholeStats 实例。"""
        return WholeStats(
            minimum=self.minimum,
            maximum=self.maximum,
            total=self.total,
            count=self.count,
            non_numeric_count=self.non_numeric_count,
        )

    def _fold_int(self, value: int) -> None:
        """按双精度范围校验并折叠整型数值。Args: value。"""
        if -_EXACT_FLOAT_INT_LIMIT <= value <= _EXACT_FLOAT_INT_LIMIT:
            self._add_number(float(value), Decimal(value))
            return
        try:
            number = float(value)
        except OverflowError:
            self.non_numeric_count += 1
            return
        if not math.isfinite(number):
            self.non_numeric_count += 1
            return
        self._add_number(number, Decimal(str(number)))

    def _fold_other(self, value: object) -> None:
        """折叠布尔、字符串或其他非基础数值类型单元格。Args: value。"""
        if isinstance(value, bool):
            self._add_number(
                1.0 if value else 0.0,
                _DECIMAL_ONE if value else _DECIMAL_ZERO,
            )
            return
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                return
            try:
                number = float(stripped)
            except (ValueError, OverflowError):
                self.non_numeric_count += 1
                return
            if not math.isfinite(number):
                self.non_numeric_count += 1
                return
            self._add_number(number, Decimal(str(number)))
            return
        self.non_numeric_count += 1

    def _add_number(self, number: float, decimal_value: Decimal) -> None:
        """在活跃高精度上下文内并入单个已验证有限数值。

        Args: number, decimal_value。
        """
        if self.minimum is None or number < self.minimum:
            self.minimum = number
        if self.maximum is None or number > self.maximum:
            self.maximum = number
        self.total = (
            decimal_value if self.total is None else self.total + decimal_value
        )
        self.count += 1


async def read_tdengine_whole_stats(
    client: AsyncTdengineClient,
    table_id: uuid.UUID,
    keys: Sequence[str],
    exclude_row_id: uuid.UUID | None,
) -> dict[str, WholeStats]:
    """流式顺序扫描台账子表并按分层遮蔽规则折叠各列高精度聚合统计底数。

    Args: client, table_id, keys, exclude_row_id。
    """
    unique_keys = tuple(sorted(set(keys)))
    if not unique_keys:
        return {}
    subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
    accumulators = tuple((key, _ColumnAccumulator()) for key in unique_keys)
    has_rows = False
    last_ts_us: int | None = None
    seen_at_last_ts: set[str] = set()
    is_strict_after = False
    while True:
        sql = _build_page_sql(
            subtable,
            exclude_row_id,
            last_ts_us,
            is_strict_after=is_strict_after,
        )
        page = await _query_stats_rows(client, sql)
        if not page:
            break
        folded_any = _fold_page_rows(
            page, accumulators, last_ts_us, seen_at_last_ts
        )
        has_rows = has_rows or folded_any
        if len(page) < WHOLE_STATS_PAGE_ROWS:
            break
        first_ts_us = _row_ts_us(page[0])
        tail_ts_us = _row_ts_us(page[-1])
        if first_ts_us == tail_ts_us:
            seen_at_tail = _collect_tail_ids(page, tail_ts_us)
            if last_ts_us == tail_ts_us:
                seen_at_tail.update(seen_at_last_ts)
            drain_sql = _build_exact_ts_sql(
                subtable, exclude_row_id, tail_ts_us
            )
            drain_rows = await _query_stats_rows(client, drain_sql)
            has_rows = (
                _fold_page_rows(
                    drain_rows, accumulators, tail_ts_us, seen_at_tail
                )
                or has_rows
            )
            last_ts_us = tail_ts_us
            seen_at_last_ts = set()
            is_strict_after = True
        else:
            last_ts_us = tail_ts_us
            seen_at_last_ts = _collect_tail_ids(page, tail_ts_us)
            is_strict_after = False
        await asyncio.sleep(0)
    if not has_rows:
        return {}
    return {key: acc.to_whole_stats() for key, acc in accumulators}


async def _query_stats_rows(
    client: AsyncTdengineClient, sql: str
) -> list[_RawStatsRow]:
    """执行整列统计只读元组查询并在子表缺失时返回空列表。Args: client, sql。"""
    try:
        _columns, rows = await client.query_rows(sql)
        return rows
    except TdengineError as error:
        if error.is_table_not_found:
            return []
        raise


def _fold_page_rows(
    page: Sequence[_RawStatsRow],
    accumulators: tuple[tuple[str, _ColumnAccumulator], ...],
    last_ts_us: int | None,
    seen_at_last_ts: set[str],
) -> bool:
    """跳过跨页重叠行并在单次共享精度上下文内折叠整页单元格。

    Args: page, accumulators, last_ts_us, seen_at_last_ts。
    """
    folded_any = False
    check_overlap = last_ts_us is not None and bool(seen_at_last_ts)
    with localcontext(_WHOLE_STATS_CONTEXT):
        for row in page:
            if check_overlap:
                row_ts_us = _row_ts_us(row)
                if row_ts_us == last_ts_us:
                    if str(row[1]) in seen_at_last_ts:
                        continue
                else:
                    check_overlap = False
            folded_any = True
            _fold_payload_row(row[2], accumulators)
    return folded_any


def _fold_payload_row(
    raw_payload: object,
    accumulators: tuple[tuple[str, _ColumnAccumulator], ...],
) -> None:
    """解包单行载荷并按分层遮蔽规则折叠全部目标列。

    Args: raw_payload, accumulators。
    """
    values, overrides, computed = decode_payload_layers(raw_payload)
    if computed is None and overrides is None:
        for key, acc in accumulators:
            if key in values:
                acc.fold(values[key])
        return
    for key, acc in accumulators:
        acc.fold(_effective_cell(values, overrides, computed, key))


def _collect_tail_ids(
    page: Sequence[_RawStatsRow], tail_ts_us: int
) -> set[str]:
    """从页尾向前收集同属尾微秒的全部行标识集合。Args: page, tail_ts_us。"""
    seen: set[str] = set()
    for index in range(len(page) - 1, -1, -1):
        if _row_ts_us(page[index]) != tail_ts_us:
            break
        seen.add(str(page[index][1]))
    return seen


def _row_ts_us(row: _RawStatsRow) -> int:
    """将统计行元组首列时间戳换算为 UTC 微秒整数。Args: row。"""
    return datetime_to_us(parse_tdengine_timestamp(row[0]))


def _build_page_sql(
    subtable: str,
    exclude_row_id: uuid.UUID | None,
    last_ts_us: int | None,
    *,
    is_strict_after: bool,
) -> str:
    """构造单页单列时间顺序整列统计扫描 SQL 语句。

    Args: subtable, exclude_row_id, last_ts_us, is_strict_after。
    """
    conditions: list[str] = []
    if exclude_row_id is not None:
        conditions.append(
            f"row_id != {quote_tdengine_str(str(exclude_row_id))}"
        )
    if last_ts_us is not None:
        operator = ">" if is_strict_after else ">="
        conditions.append(f"ts {operator} {last_ts_us}")
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    return (
        f"SELECT ts, row_id, payload FROM {subtable}"  # noqa: S608
        f"{where} ORDER BY ts ASC LIMIT {WHOLE_STATS_PAGE_ROWS}"
    )


def _build_exact_ts_sql(
    subtable: str,
    exclude_row_id: uuid.UUID | None,
    ts_us: int,
) -> str:
    """构造单微秒全量同伴补扫 SQL 语句以防极密同微秒截断。

    Args: subtable, exclude_row_id, ts_us。
    """
    conditions = [f"ts = {ts_us}"]
    if exclude_row_id is not None:
        conditions.append(
            f"row_id != {quote_tdengine_str(str(exclude_row_id))}"
        )
    return (
        f"SELECT ts, row_id, payload FROM {subtable} "  # noqa: S608
        f"WHERE {' AND '.join(conditions)}"
    )


def _effective_cell(
    values: Mapping[str, object],
    overrides: Mapping[str, object] | None,
    computed: Mapping[str, object] | None,
    key: str,
) -> object:
    """按公式层、人工修正层与原始值层的遮蔽规则提取单格生效值。

    Args: values, overrides, computed, key。
    """
    if computed is not None and key in computed:
        return computed[key]
    if overrides is not None:
        entry: object = overrides.get(key)
        if isinstance(entry, dict):
            typed_entry = cast("dict[str, object]", entry)
            value = typed_entry.get(_OVERRIDE_VALUE_KEY)
            if value is not None:
                return value
    if key in values:
        return values[key]
    return None
