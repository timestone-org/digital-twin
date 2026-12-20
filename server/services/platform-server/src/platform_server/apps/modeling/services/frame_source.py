"""提供从台账数据加载并预取建模特征帧的能力。"""

import math
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from lib.errors.base import FieldError, ValidationFailed
from platform_server.apps.dataset.services import (
    ColumnSpec,
    EffectiveRow,
    EffectiveWindow,
    column_service,
    parse_boolean,
    record_read,
    table_service,
)
from platform_server.apps.modeling.operators import (
    CellValue,
    Frame,
    FrameColumn,
    Provenance,
    registry,
)
from platform_server.apps.modeling.operators.frame import DataPeriod
from platform_server.apps.modeling.schemas.graph import PipelineGraph

_RELATIVE = re.compile(r"^-(\d{1,6})([mhdw])$")  # 相对时间表达式模式
_UNITS = {  # 相对时间单位对应的时长
    "m": timedelta(minutes=1),
    "h": timedelta(hours=1),
    "d": timedelta(days=1),
    "w": timedelta(weeks=1),
}
ROW_SOURCE_ALL = "all"  # 表示不限行来源的参数值

_DTYPES = {"number": "number", "bool": "bool", "string": "string"}  # 列类型映射


@dataclass(frozen=True)
class SourceRequest:
    """单次台账取数的请求参数。"""

    table_code: str
    columns: tuple[str, ...]
    since: str
    until: str
    row_source: str
    row_limit: int


async def load_frame(
    session: AsyncSession, *, request: SourceRequest, now: datetime
) -> Frame:
    """按取数请求从台账加载特征帧。Args: session, request, now。"""
    table_id = await table_service.resolve_table_code(
        session, request.table_code
    )
    table = await table_service.get_table(session, table_id)
    specs = await column_service.list_column_specs(session, table_id=table_id)
    columns = _selected(specs, request.columns)
    since = resolve_moment(request.since, now, "since")
    until = resolve_moment(request.until, now, "until") or now
    scan = await record_read.scan_effective(
        session,
        window=EffectiveWindow(
            table_id=table_id,
            since=since,
            until=until,
            sources=_sources(request.row_source),
        ),
        limit=request.row_limit,
    )
    window = _Window(
        since=since,
        until=until,
        is_truncated=scan.is_truncated,
        observed_until=now,
        data_period=(
            _period_of_rows(table.collect_interval_ms, scan.rows)
            if table.collect_mode == "aggregate"
            and request.row_source in ("collect", ROW_SOURCE_ALL)
            else None
        ),
    )
    return _build(columns, scan.rows, request, window)


def _period_of_rows(
    interval_ms: int, rows: tuple[EffectiveRow, ...]
) -> DataPeriod | None:
    """在采样行与给定周期完全一致时返回固定数据周期。

    Args: interval_ms, rows。
    """
    if len(rows) <= 1:
        return None
    interval = timedelta(milliseconds=interval_ms)
    if any(row.source != "collect" for row in rows) or any(
        right.ts - left.ts != interval for left, right in pairwise(rows)
    ):
        return None
    return DataPeriod(kind="fixed", interval_ms=interval_ms)


@dataclass(frozen=True)
class _Window:
    """本次查询的实际时间范围与截断状态。"""

    since: datetime | None
    until: datetime
    is_truncated: bool
    observed_until: datetime
    data_period: DataPeriod | None


def _build(
    columns: tuple[ColumnSpec, ...],
    rows: tuple[EffectiveRow, ...],
    request: SourceRequest,
    window: _Window,
) -> Frame:
    """将台账有效行组装为特征帧并统计转换失败数。

    Args: columns, rows, request, window。
    """
    failures = [0] * len(columns)
    matrix: list[tuple[CellValue, ...]] = []
    for row in rows:
        cells: list[CellValue] = []
        for position, column in enumerate(columns):
            value, is_bad = _coerce(row.values.get(column.key), column)
            failures[position] += int(is_bad)
            cells.append(value)
        matrix.append(tuple(cells))
    return Frame(
        columns=tuple(
            FrameColumn(
                key=column.key,
                name=column.name,
                dtype=_DTYPES.get(column.data_type, "string"),
                unit=column.unit,
                coerce_failed=failures[position],
            )
            for position, column in enumerate(columns)
        ),
        rows=tuple(matrix),
        index=tuple(int(row.ts.timestamp() * 1000) for row in rows),
        provenance=Provenance(
            table_codes=(request.table_code,),
            since=window.since,
            until=window.until,
            is_truncated=window.is_truncated,
            observed_until=window.observed_until,
            data_period=window.data_period,
        ),
    )


def _selected(
    specs: tuple[ColumnSpec, ...], wanted: tuple[str, ...]
) -> tuple[ColumnSpec, ...]:
    """校验并挑选取数列配置。Args: specs, wanted。"""
    if not wanted:
        return specs
    if len(set(wanted)) != len(wanted):
        raise ValidationFailed(
            "取数配置里的列不能重复",
            details=(
                FieldError(
                    field="columns",
                    code="duplicate_column",
                    message="取数列不能重复",
                ),
            ),
        )
    known = {spec.key: spec for spec in specs}
    missing = [key for key in wanted if key not in known]
    if missing:
        raise ValidationFailed(
            "取数配置里的列在台账上不存在",
            details=tuple(
                FieldError(
                    field="columns",
                    code="unknown_column",
                    message=f"没有列「{key}」",
                )
                for key in missing
            ),
        )
    return tuple(known[key] for key in wanted)


def _sources(row_source: str) -> tuple[str, ...]:
    """将行来源参数转换为台账筛选元组。Args: row_source。"""
    return () if row_source == ROW_SOURCE_ALL else (row_source,)


def _coerce(value: object, column: ColumnSpec) -> tuple[CellValue, bool]:
    """按列类型转换单元格值并标记是否转换失败。Args: value, column。"""
    if value is None:
        return None, False
    if column.data_type == "number":
        return _as_number(value)
    if column.data_type == "bool":
        if isinstance(value, float) and not math.isfinite(value):
            return None, True
        parsed = parse_boolean(value)
        return parsed, parsed is None
    return (str(value), False)


def _as_number(value: object) -> tuple[CellValue, bool]:
    """将值转换为有限浮点数并标记是否失败。Args: value。"""
    try:
        number = (
            float(value)
            if isinstance(value, (int, float))
            else float(str(value))
        )
    except (ValueError, OverflowError):
        return None, True
    return (number, False) if math.isfinite(number) else (None, True)


def resolve_moment(raw: str, now: datetime, field: str) -> datetime | None:
    """将时间参数解析为 UTC 时刻，空串表示不限。Args: raw, now, field。"""
    text = raw.strip()
    if not text:
        return None
    relative = _RELATIVE.match(text)
    if relative is not None:
        return now - _UNITS[relative.group(2)] * int(relative.group(1))
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        raise ValidationFailed(
            "时刻写法不认识",
            details=(
                FieldError(
                    field=field,
                    code="bad_moment",
                    message="要么是完整时刻，要么是 -90d / -12h 这类相对写法",
                ),
            ),
        ) from None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


@dataclass(frozen=True)
class Prefetched:
    """图上取数节点的预取帧与失败原因汇总。"""

    frames: dict[str, Frame]
    failures: dict[str, str]


async def prefetch(
    session: AsyncSession, *, graph: PipelineGraph, now: datetime
) -> Prefetched:
    """为图中全部取数节点预取数据帧并收集单节点失败原因。

    Args: session, graph, now。
    """
    frames: dict[str, Frame] = {}
    failures: dict[str, str] = {}
    for node in graph.nodes:
        loader = _LOADERS.get(node.operator)
        if loader is None:
            continue
        config = registry.get(node.operator).CONFIG_MODEL.model_validate(
            node.config
        )
        try:
            frames[node.id] = await loader(session, config.model_dump(), now)
        except AppError as error:
            failures[node.id] = error.message
    return Prefetched(frames=frames, failures=failures)


async def _load_ledger(
    session: AsyncSession, config: dict[str, object], now: datetime
) -> Frame:
    """按台账源算子配置加载特征帧。Args: session, config, now。"""
    return await load_frame(
        session,
        request=SourceRequest(
            table_code=str(config["table_code"]),
            columns=_str_tuple(config["columns"]),
            since=str(config["since"]),
            until=str(config["until"]),
            row_source=str(config["row_source"]),
            row_limit=int(str(config["row_limit"])),
        ),
        now=now,
    )


_LOADERS = {"ledger_source": _load_ledger}  # 取数算子到加载函数的映射


def _str_tuple(raw: object) -> tuple[str, ...]:
    """将列表参数转换为字符串元组。Args: raw。"""
    if not isinstance(raw, list):
        return ()
    return tuple(str(item) for item in cast("list[object]", raw))
