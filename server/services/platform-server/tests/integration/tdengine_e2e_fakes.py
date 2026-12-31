"""提供 platform-server TDengine 端到端测试的无容器离线内存客户端替身。"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from lib.db import (
    TdengineError,
    TdengineErrorKind,
    TdengineStmt2Batch,
)
from timeseries import (
    TDENGINE_DATASET_RECORDS_STABLE,
    TDENGINE_POINT_HISTORY_STABLE,
)

_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)  # Unix 纪元零点时刻
_TABLE_NOT_FOUND_CODE = 0x2662  # TDengine 表不存在错误码
_FROM_TABLE_RE = re.compile(r"\bFROM\s+`([^`]+)`")  # FROM 目标表名提取模式
_DROP_TABLE_RE = re.compile(  # DROP TABLE 目标表名提取模式
    r"\bDROP\s+TABLE\s+IF\s+EXISTS\s+`([^`]+)`"
)
_DELETE_TABLE_RE = re.compile(  # DELETE FROM 目标表名提取模式
    r"\bDELETE\s+FROM\s+`([^`]+)`"
)
_TBNAME_IN_RE = re.compile(r"\btbname\s+IN\s*\(([^)]*)\)")  # 子表白名单模式
_SOURCE_IN_RE = re.compile(r"\bsource\s+IN\s*\(([^)]*)\)")  # 来源白名单模式
_QUOTED_STR_RE = re.compile(r"'((?:[^'\\]|\\.|'')*)'")  # 单引号字面量提取模式
_TS_CMP_RE = re.compile(r"\bts\s*(=|>=|<=|>|<)\s*(-?\d+)")  # 时间戳比较模式
_ROW_ID_CMP_RE = re.compile(  # 行标识比较提取模式
    r"\brow_id\s*(=|!=|<|>)\s*'((?:[^'\\]|\\.|'')*)'"
)
_LIMIT_RE = re.compile(r"\bLIMIT\s+(\d+)\b")  # 返回行数上限提取模式
_INTERVAL_RE = re.compile(  # INTERVAL 分桶宽与偏移提取模式
    r"\bINTERVAL\(\s*(\d+)u(?:\s*,\s*(\d+)u)?\s*\)"
)
_MULTI_CURSOR_RE = re.compile(  # 点位历史多表游标条件提取模式
    r"\(ts > (-?\d+) OR \(ts = -?\d+ AND "
    r"\(source_id > '((?:[^'\\]|\\.|'')*)' OR "
    r"\(source_id = '(?:[^'\\]|\\.|'')*' AND "
    r"point_code > '((?:[^'\\]|\\.|'')*)'\)\)\)\)"
)
_RECORD_AFTER_KEY_RE = re.compile(  # 台账倒序复合游标提取模式
    r"\(ts < (-?\d+) OR \(ts = -?\d+ AND row_id < '((?:[^'\\]|\\.|'')*)'\)\)"
)
_RECORD_PAST_KEY_RE = re.compile(  # 台账正序复合游标提取模式
    r"\(ts > (-?\d+) OR \(ts = -?\d+ AND row_id > '((?:[^'\\]|\\.|'')*)'\)\)"
)

type _PointSample = tuple[int, float | None, str | None, str]
type _ResultRows = tuple[tuple[str, ...], list[tuple[object, ...]]]


@dataclass(frozen=True)
class _DatasetRow:
    """保存内存台账子表中的单条复合主键记录。"""

    ts_us: int
    row_id: str
    payload: bytes
    has_overrides: bool
    source: str
    created_by: str | None
    created_by_name: str | None
    created_at_us: int
    updated_at_us: int


def _format_utc(ts_us: int) -> str:
    """将 UTC 微秒时间戳格式化为 TDengine 标准时间字符串。Args: ts_us。"""
    moment = _EPOCH_UTC + timedelta(microseconds=ts_us)
    if moment.microsecond:
        return f"{moment:%Y-%m-%d %H:%M:%S.%f} UTC"
    return f"{moment:%Y-%m-%d %H:%M:%S} UTC"


def _unescape_sql_literal(raw: str) -> str:
    """还原 SQL 单引号字面量中的转义字符。Args: raw。"""
    return raw.replace("\\'", "'").replace("''", "'").replace("\\\\", "\\")


def _extract_quoted_literals(fragment: str) -> list[str]:
    """从 SQL 列表片段中提取全部单引号字符串字面量。Args: fragment。"""
    return [
        _unescape_sql_literal(match.group(1))
        for match in _QUOTED_STR_RE.finditer(fragment)
    ]


def _table_not_found(subtable: str) -> TdengineError:
    """构造与真实 TDengine 一致的子表缺失异常。Args: subtable。"""
    return TdengineError(
        f"Table does not exist: {subtable}",
        kind=TdengineErrorKind.TABLE_NOT_FOUND,
        vendor_code=_TABLE_NOT_FOUND_CODE,
    )


def _split_select_items(sql: str) -> list[str]:
    """按顶层逗号拆分 SELECT 子句中的投影表达式清单。Args: sql。"""
    select_part = sql[len("SELECT ") : sql.index(" FROM ")]
    items: list[str] = []
    depth = 0
    token_start = 0
    for index, character in enumerate(select_part):
        if character == "(":
            depth += 1
        elif character == ")":
            depth -= 1
        elif character == "," and depth == 0:
            items.append(select_part[token_start:index].strip())
            token_start = index + 1
    items.append(select_part[token_start:].strip())
    return items


def _column_names_from_items(items: Sequence[str]) -> tuple[str, ...]:
    """从 SELECT 投影表达式列表推导结果列名称元组。Args: items。"""
    columns: list[str] = []
    for item in items:
        if item.upper().startswith("LAST_ROW(") and item.endswith(")"):
            inner = item[len("LAST_ROW(") : -1]
            columns.extend(
                f"last_row({part.strip()})" for part in inner.split(",")
            )
        elif " AS " in item:
            columns.append(item.rsplit(" AS ", 1)[1].strip())
        else:
            columns.append(item.strip())
    return tuple(columns)


def _strip_alias(expr: str) -> str:
    """剥离投影表达式尾部的 AS 别名并返回核心表达式。Args: expr。"""
    if " AS " in expr:
        return expr.rsplit(" AS ", 1)[0].strip()
    return expr.strip()


def _extract_limit(sql: str) -> int | None:
    """从 SQL 尾部提取可选 LIMIT 整数上限。Args: sql。"""
    match = _LIMIT_RE.search(sql)
    return int(match.group(1)) if match is not None else None


def _compare_int(left: int, operator: str, right: int) -> bool:
    """执行整数时间戳的五种基本比较运算。Args: left, operator, right。"""
    if operator == "=":
        return left == right
    if operator == ">=":
        return left >= right
    if operator == "<=":
        return left <= right
    if operator == ">":
        return left > right
    return left < right


def _compare_text(left: str, operator: str, right: str) -> bool:
    """执行字符串标识的四种基本比较运算。Args: left, operator, right。"""
    if operator == "=":
        return left == right
    if operator == "!=":
        return left != right
    if operator == "<":
        return left < right
    return left > right


def _extract_ts_bounds(sql: str) -> list[tuple[str, int]]:
    """提取 SQL 条件中全部时间戳比较约束列表。Args: sql。"""
    return [
        (match.group(1), int(match.group(2)))
        for match in _TS_CMP_RE.finditer(sql)
    ]


def _extract_composite_bound(
    pattern: re.Pattern[str], sql: str
) -> tuple[tuple[int, str] | None, str]:
    """剥离并解析 SQL 中的台账复合游标子句。Args: pattern, sql。"""
    match = pattern.search(sql)
    if match is None:
        return None, sql
    bound = (int(match.group(1)), _unescape_sql_literal(match.group(2)))
    return bound, sql.replace(match.group(0), "")


def _record_sort_key(entry: _DatasetRow) -> tuple[int, str]:
    """提取台账行用于排序与末行比较的复合主键二元组。Args: entry。"""
    return (entry.ts_us, entry.row_id)


def _matches_ts_bounds(ts_us: int, bounds: Sequence[tuple[str, int]]) -> bool:
    """校验时间戳是否同时满足全部比较约束。Args: ts_us, bounds。"""
    return all(
        _compare_int(ts_us, operator, bound) for operator, bound in bounds
    )


def _eval_point_agg(
    expr: str,
    *,
    subtable: str,
    bucket_us: int | None,
    samples: Sequence[_PointSample],
) -> object:
    """在有序点位样本桶上求值单个 TDengine 聚合投影表达式。

    Args: expr, subtable, bucket_us, samples。
    """
    core = _strip_alias(expr)
    if core == "tbname":
        return subtable
    if core == "_WSTART":
        assert bucket_us is not None
        return _format_utc(bucket_us)
    if core == "COUNT(*)":
        return len(samples)
    numeric = [item[1] for item in samples if item[1] is not None]
    texts = [item[2] for item in samples if item[2] is not None]
    agg_map: dict[str, object] = {
        "COUNT(value_num)": len(numeric),
        "COUNT(value_text)": len(texts),
        "SUM(value_num)": sum(numeric) if numeric else None,
        "AVG(value_num)": (sum(numeric) / len(numeric)) if numeric else None,
        "MIN(value_num)": min(numeric) if numeric else None,
        "MAX(value_num)": max(numeric) if numeric else None,
        "FIRST(value_num)": numeric[0] if numeric else None,
        "LAST(value_num)": numeric[-1] if numeric else None,
        "FIRST(value_text)": texts[0] if texts else None,
        "LAST(value_text)": texts[-1] if texts else None,
    }
    if core in agg_map:
        return agg_map[core]
    raise ValueError(f"离线 TDengine 替身暂不支持点位聚合表达式：{core}")


def _project_dataset_field(row: _DatasetRow, field_name: str) -> object:
    """按列名读取台账记录对应列值并转换为驱动返回格式。

    Args: row, field_name。
    """
    fields: dict[str, object] = {
        "ts": _format_utc(row.ts_us),
        "row_id": row.row_id,
        "payload": row.payload,
        "has_overrides": row.has_overrides,
        "source": row.source,
        "created_by": row.created_by,
        "created_by_name": row.created_by_name,
        "created_at": _format_utc(row.created_at_us),
        "updated_at": _format_utc(row.updated_at_us),
    }
    if field_name in fields:
        return fields[field_name]
    raise ValueError(f"离线 TDengine 替身暂不支持台账列：{field_name}")


def _project_dataset_row(
    row: _DatasetRow, items: Sequence[str]
) -> tuple[object, ...]:
    """按 SELECT 列清单将单条台账记录投影为位置元组。Args: row, items。"""
    projected: list[object] = []
    for item in items:
        if item.upper().startswith("LAST_ROW(") and item.endswith(")"):
            inner = item[len("LAST_ROW(") : -1]
            projected.extend(
                _project_dataset_field(row, part.strip())
                for part in inner.split(",")
            )
        else:
            projected.append(_project_dataset_field(row, _strip_alias(item)))
    return tuple(projected)


class OfflinePlatformTdengineClient:
    """在无 TDengine 服务容器的 CI 环境中模拟双超级表与子表查询写入语义。"""

    def __init__(self) -> None:
        """初始化点位历史与台账记录双超级表内存存储结构。"""
        self._point_rows: dict[
            str, dict[int, tuple[float | None, str | None, str]]
        ] = {}
        self._point_tags: dict[str, tuple[str, str]] = {}
        self._record_rows: dict[str, dict[tuple[int, str], _DatasetRow]] = {}

    async def ping(self) -> bool:
        """返回内存替身连通探活成功。"""
        return True

    async def dispose(self) -> None:
        """释放内存替身占用资源。"""
        return

    async def execute(self, sql: str, *, timeout_s: float | None = None) -> int:
        """模拟建库建表、删表及按时间范围删除台账记录。Args: sql, timeout_s。"""
        del timeout_s
        drop_match = _DROP_TABLE_RE.search(sql)
        if drop_match is not None:
            table_name = drop_match.group(1)
            self._record_rows.pop(table_name, None)
            self._point_rows.pop(table_name, None)
            self._point_tags.pop(table_name, None)
            return 0
        delete_match = _DELETE_TABLE_RE.search(sql)
        if delete_match is not None:
            return self._execute_delete(delete_match.group(1), sql)
        return 0

    async def stmt2_insert(
        self,
        sql: str,
        batches: Sequence[TdengineStmt2Batch],
        *,
        timeout_s: float | None = None,
    ) -> int:
        """按目标超级表将 STMT2 批量写入落入内存点位表或台账表。

        Args: sql, batches, timeout_s。
        """
        del timeout_s
        if TDENGINE_POINT_HISTORY_STABLE in sql:
            return self._insert_point_batches(batches)
        if TDENGINE_DATASET_RECORDS_STABLE in sql:
            return self._insert_record_batches(batches)
        raise ValueError(f"离线 TDengine 替身无法识别 STMT2 语句：{sql}")

    async def query_rows(
        self, sql: str, *, timeout_s: float | None = None
    ) -> _ResultRows:
        """解析并执行点位历史与台账记录的结构化只读查询。

        Args: sql, timeout_s。
        """
        del timeout_s
        from_match = _FROM_TABLE_RE.search(sql)
        if from_match is None:
            raise ValueError(f"离线 TDengine 替身无法提取表名：{sql}")
        table_name = from_match.group(1)
        items = _split_select_items(sql)
        columns = _column_names_from_items(items)
        if table_name == TDENGINE_POINT_HISTORY_STABLE:
            rows = self._query_point_super(sql, items)
            return columns, rows
        if table_name == TDENGINE_DATASET_RECORDS_STABLE:
            rows = self._query_record_super(sql, items)
            return columns, rows
        if table_name.startswith("cph_"):
            rows = self._query_point_subtable(table_name, sql, items)
            return columns, rows
        if table_name.startswith("pdr_"):
            rows = self._query_record_subtable(table_name, sql, items)
            return columns, rows
        raise ValueError(f"离线 TDengine 替身未识别目标表：{table_name}")

    async def query(
        self, sql: str, *, timeout_s: float | None = None
    ) -> list[dict[str, object]]:
        """执行只读查询并将元组结果按列名组装为字典列表。

        Args: sql, timeout_s。
        """
        columns, rows = await self.query_rows(sql, timeout_s=timeout_s)
        return [dict(zip(columns, row, strict=True)) for row in rows]

    def _insert_point_batches(
        self, batches: Sequence[TdengineStmt2Batch]
    ) -> int:
        """写入点位历史子表批次并维护标签映射。Args: batches。"""
        affected = 0
        for batch in batches:
            self._point_tags[batch.table_name] = (
                str(batch.tags[0].value),
                str(batch.tags[1].value),
            )
            bucket = self._point_rows.setdefault(batch.table_name, {})
            ts_values, numeric_values, text_values, quality_values = (
                column.values for column in batch.columns
            )
            for index, raw_ts in enumerate(ts_values):
                assert isinstance(raw_ts, int)
                raw_numeric = numeric_values[index]
                raw_text = text_values[index]
                raw_quality = quality_values[index]
                assert raw_numeric is None or isinstance(
                    raw_numeric, int | float
                )
                assert raw_text is None or isinstance(raw_text, str)
                assert isinstance(raw_quality, str)
                reading = None if raw_numeric is None else float(raw_numeric)
                bucket[raw_ts] = (reading, raw_text, raw_quality)
                affected += 1
        return affected

    def _insert_record_batches(
        self, batches: Sequence[TdengineStmt2Batch]
    ) -> int:
        """写入台账记录子表批次并按复合主键覆盖更新。Args: batches。"""
        affected = 0
        for batch in batches:
            bucket = self._record_rows.setdefault(batch.table_name, {})
            columns = [column.values for column in batch.columns]
            for index in range(len(columns[0])):
                ts_us, row_id, payload, has_overrides, source = (
                    columns[0][index],
                    columns[1][index],
                    columns[2][index],
                    columns[3][index],
                    columns[4][index],
                )
                created_by, created_by_name, created_at_us, updated_at_us = (
                    columns[5][index],
                    columns[6][index],
                    columns[7][index],
                    columns[8][index],
                )
                assert isinstance(ts_us, int)
                assert isinstance(row_id, str)
                assert isinstance(payload, bytes)
                assert isinstance(has_overrides, bool)
                assert isinstance(source, str)
                assert created_by is None or isinstance(created_by, str)
                assert created_by_name is None or isinstance(
                    created_by_name, str
                )
                assert isinstance(created_at_us, int)
                assert isinstance(updated_at_us, int)
                bucket[(ts_us, row_id)] = _DatasetRow(
                    ts_us=ts_us,
                    row_id=row_id,
                    payload=payload,
                    has_overrides=has_overrides,
                    source=source,
                    created_by=created_by,
                    created_by_name=created_by_name,
                    created_at_us=created_at_us,
                    updated_at_us=updated_at_us,
                )
                affected += 1
        return affected

    def _execute_delete(self, table_name: str, sql: str) -> int:
        """按 WHERE 时间戳条件从台账子表删除记录并返回删除行数。

        Args: table_name, sql。
        """
        bucket = self._record_rows.get(table_name)
        if bucket is None:
            raise _table_not_found(table_name)
        bounds = _extract_ts_bounds(sql)
        victims = [key for key in bucket if _matches_ts_bounds(key[0], bounds)]
        for key in victims:
            del bucket[key]
        return len(victims)

    def _query_point_subtable(
        self, table_name: str, sql: str, items: Sequence[str]
    ) -> list[tuple[object, ...]]:
        """执行单点位子表的最新行、区间扫描、原生分桶与月度聚合查询。

        Args: table_name, sql, items。
        """
        bucket = self._point_rows.get(table_name)
        if bucket is None:
            raise _table_not_found(table_name)
        if "LAST_ROW(" in sql:
            if not bucket:
                return []
            latest_ts = max(bucket)
            value_num, value_text, quality = bucket[latest_ts]
            return [(_format_utc(latest_ts), value_num, value_text, quality)]
        interval_match = _INTERVAL_RE.search(sql)
        if interval_match is not None:
            return self._aggregate_point_interval(
                table_name, bucket, sql, items, interval_match
            )
        if "COUNT(*) AS total_count" in sql:
            return self._aggregate_point_window(table_name, bucket, sql, items)
        return self._scan_point_subtable(bucket, sql)

    def _query_point_super(
        self, sql: str, items: Sequence[str]
    ) -> list[tuple[object, ...]]:
        """执行点位历史超级表的分区最新行、聚合与多点位区间扫描查询。

        Args: sql, items。
        """
        tb_match = _TBNAME_IN_RE.search(sql)
        selected_tables = (
            _extract_quoted_literals(tb_match.group(1))
            if tb_match is not None
            else list(self._point_rows)
        )
        if "LAST_ROW(" in sql:
            return self._query_point_super_latest(selected_tables)
        interval_match = _INTERVAL_RE.search(sql)
        if interval_match is not None:
            rows: list[tuple[object, ...]] = []
            for table_name in selected_tables:
                bucket = self._point_rows.get(table_name)
                if bucket:
                    rows.extend(
                        self._aggregate_point_interval(
                            table_name, bucket, sql, items, interval_match
                        )
                    )
            return rows
        if "COUNT(*) AS total_count" in sql:
            rows = []
            for table_name in selected_tables:
                bucket = self._point_rows.get(table_name)
                if bucket:
                    rows.extend(
                        self._aggregate_point_window(
                            table_name, bucket, sql, items
                        )
                    )
            return rows
        return self._scan_point_super(selected_tables, sql)

    def _query_point_super_latest(
        self, selected_tables: Sequence[str]
    ) -> list[tuple[object, ...]]:
        """批量提取多个点位子表的最新一条样本元组。Args: selected_tables。"""
        rows: list[tuple[object, ...]] = []
        for table_name in selected_tables:
            bucket = self._point_rows.get(table_name)
            if not bucket:
                continue
            latest_ts = max(bucket)
            value_num, value_text, quality = bucket[latest_ts]
            rows.append(
                (
                    table_name,
                    _format_utc(latest_ts),
                    value_num,
                    value_text,
                    quality,
                )
            )
        return rows

    def _scan_point_subtable(
        self,
        bucket: dict[int, tuple[float | None, str | None, str]],
        sql: str,
    ) -> list[tuple[object, ...]]:
        """按时间戳过滤并升序截取单点位子表原始样本。Args: bucket, sql。"""
        bounds = _extract_ts_bounds(sql)
        matched = [
            (_format_utc(ts_us), row[0], row[1], row[2])
            for ts_us, row in sorted(bucket.items())
            if _matches_ts_bounds(ts_us, bounds)
        ]
        limit = _extract_limit(sql)
        return matched[:limit] if limit is not None else matched

    def _scan_point_super(
        self, selected_tables: Sequence[str], sql: str
    ) -> list[tuple[object, ...]]:
        """跨多子表扫描并按时间与点位标识升序分页返回原始样本。

        Args: selected_tables, sql。
        """
        cursor_match = _MULTI_CURSOR_RE.search(sql)
        cursor_bound: tuple[int, str, str] | None = None
        sql_without_cursor = sql
        if cursor_match is not None:
            cursor_bound = (
                int(cursor_match.group(1)),
                _unescape_sql_literal(cursor_match.group(2)),
                _unescape_sql_literal(cursor_match.group(3)),
            )
            sql_without_cursor = sql.replace(cursor_match.group(0), "")
        bounds = _extract_ts_bounds(sql_without_cursor)
        ranked: list[tuple[int, str, str, tuple[object, ...]]] = []
        for table_name in selected_tables:
            bucket = self._point_rows.get(table_name)
            tags = self._point_tags.get(table_name)
            if not bucket or tags is None:
                continue
            source_id, point_code = tags
            for ts_us, row in bucket.items():
                if not _matches_ts_bounds(ts_us, bounds):
                    continue
                if cursor_bound is not None and not (
                    (ts_us, source_id, point_code) > cursor_bound
                ):
                    continue
                payload_row: tuple[object, ...] = (
                    source_id,
                    point_code,
                    _format_utc(ts_us),
                    row[0],
                    row[1],
                    row[2],
                )
                ranked.append((ts_us, source_id, point_code, payload_row))
        ranked.sort(key=lambda item: (item[0], item[1], item[2]))
        limit = _extract_limit(sql)
        rows = [item[3] for item in ranked]
        return rows[:limit] if limit is not None else rows

    def _aggregate_point_interval(
        self,
        table_name: str,
        bucket: dict[int, tuple[float | None, str | None, str]],
        sql: str,
        items: Sequence[str],
        interval_match: re.Match[str],
    ) -> list[tuple[object, ...]]:
        """在单个点位子表上按 INTERVAL 宽度与偏移计算分桶聚合结果。

        Args: table_name, bucket, sql, items, interval_match。
        """
        width_us = int(interval_match.group(1))
        offset_us = (
            int(interval_match.group(2))
            if interval_match.group(2) is not None
            else 0
        )
        bounds = _extract_ts_bounds(sql)
        is_numeric_only = "value_num IS NOT NULL" in sql
        grouped: dict[int, list[_PointSample]] = {}
        for ts_us, row in sorted(bucket.items()):
            if not _matches_ts_bounds(ts_us, bounds):
                continue
            if is_numeric_only and row[0] is None:
                continue
            bucket_us = ((ts_us - offset_us) // width_us) * width_us + offset_us
            grouped.setdefault(bucket_us, []).append(
                (ts_us, row[0], row[1], row[2])
            )
        rows = [
            tuple(
                _eval_point_agg(
                    expr,
                    subtable=table_name,
                    bucket_us=bucket_us,
                    samples=samples,
                )
                for expr in items
            )
            for bucket_us, samples in sorted(grouped.items())
        ]
        limit = _extract_limit(sql)
        return rows[:limit] if limit is not None else rows

    def _aggregate_point_window(
        self,
        table_name: str,
        bucket: dict[int, tuple[float | None, str | None, str]],
        sql: str,
        items: Sequence[str],
    ) -> list[tuple[object, ...]]:
        """在单个点位子表上执行无 INTERVAL 的整窗口聚合计算。

        Args: table_name, bucket, sql, items。
        """
        bounds = _extract_ts_bounds(sql)
        matched = [
            (ts_us, row[0], row[1], row[2])
            for ts_us, row in sorted(bucket.items())
            if _matches_ts_bounds(ts_us, bounds)
        ]
        if not matched:
            return []
        return [
            tuple(
                _eval_point_agg(
                    expr,
                    subtable=table_name,
                    bucket_us=None,
                    samples=matched,
                )
                for expr in items
            )
        ]

    def _query_record_super(
        self, sql: str, items: Sequence[str]
    ) -> list[tuple[object, ...]]:
        """执行台账超级表的分区 LAST_ROW 批量最新记录查询。

        Args: sql, items。
        """
        tb_match = _TBNAME_IN_RE.search(sql)
        selected_tables = (
            _extract_quoted_literals(tb_match.group(1))
            if tb_match is not None
            else list(self._record_rows)
        )
        rows: list[tuple[object, ...]] = []
        for table_name in selected_tables:
            bucket = self._record_rows.get(table_name)
            if not bucket:
                continue
            latest = max(bucket.values(), key=_record_sort_key)
            rows.append((table_name, *_project_dataset_row(latest, items[1:])))
        return rows

    def _query_record_subtable(
        self, table_name: str, sql: str, items: Sequence[str]
    ) -> list[tuple[object, ...]]:
        """执行单台账子表的计数、首末行探测与条件有序扫描查询。

        Args: table_name, sql, items。
        """
        bucket = self._record_rows.get(table_name)
        if bucket is None:
            raise _table_not_found(table_name)
        if "COUNT(*) AS cnt" in sql:
            return [(len(bucket),)]
        if "FIRST(ts)" in sql:
            if not bucket:
                return []
            oldest_ts = min(entry.ts_us for entry in bucket.values())
            return [(_format_utc(oldest_ts),)]
        if "LAST_ROW(" in sql:
            if not bucket:
                return []
            latest = max(bucket.values(), key=_record_sort_key)
            return [_project_dataset_row(latest, items)]
        matched = self._filter_dataset_rows(bucket, sql)
        matched.sort(key=_record_sort_key, reverse="ORDER BY ts DESC" in sql)
        limit = _extract_limit(sql)
        selected = matched[:limit] if limit is not None else matched
        return [_project_dataset_row(entry, items) for entry in selected]

    def _filter_dataset_rows(
        self, bucket: dict[tuple[int, str], _DatasetRow], sql: str
    ) -> list[_DatasetRow]:
        """按 WHERE 子句中的时间、行标识、游标、修正与来源条件筛选台账行。

        Args: bucket, sql。
        """
        after_bound, cleaned = _extract_composite_bound(
            _RECORD_AFTER_KEY_RE, sql
        )
        past_bound, cleaned = _extract_composite_bound(
            _RECORD_PAST_KEY_RE, cleaned
        )
        ts_bounds = _extract_ts_bounds(cleaned)
        row_id_bounds = [
            (match.group(1), _unescape_sql_literal(match.group(2)))
            for match in _ROW_ID_CMP_RE.finditer(cleaned)
        ]
        require_overrides = "has_overrides = true" in cleaned
        source_match = _SOURCE_IN_RE.search(cleaned)
        allowed_sources = (
            frozenset(_extract_quoted_literals(source_match.group(1)))
            if source_match is not None
            else None
        )
        return [
            entry
            for entry in bucket.values()
            if _matches_ts_bounds(entry.ts_us, ts_bounds)
            and all(
                _compare_text(entry.row_id, operator, target)
                for operator, target in row_id_bounds
            )
            and (not require_overrides or entry.has_overrides)
            and (allowed_sources is None or entry.source in allowed_sources)
            and (after_bound is None or _record_sort_key(entry) < after_bound)
            and (past_bound is None or _record_sort_key(entry) > past_bound)
        ]
