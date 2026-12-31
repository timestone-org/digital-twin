"""提供 TDengine 台账记录的 SQL 条件编译、元组编解码与批次归并纯函数。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from lib.db import (
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_str,
)
from lib.utils.timeutils import to_utc, utcnow
from platform_server.apps.dataset.crud.store import CollectedRow, RecordWindow
from platform_server.apps.dataset.crud.tdengine_payload import (
    RecordPayload,
    decode_payload,
    encode_payload,
)
from platform_server.apps.dataset.models import DatasetRecord

type RecordRowTuple = tuple[object, ...]
type CompositeBound = tuple[int, str]


@dataclass(frozen=True)
class RawRecordTuple:
    """表示可直接交由 STMT2 写入或回插的单行规范化列值。"""

    ts_us: int
    row_id: str
    payload: bytes
    has_overrides: bool
    source: str
    created_by: str | None
    created_by_name: str | None
    created_at_us: int
    updated_at_us: int


def window_where(window: RecordWindow) -> str:
    """将 RecordWindow 的全部过滤条件编译为精确 WHERE 子句。

    Args: window。
    """
    conditions = _base_time_and_scalar_clauses(window)
    if window.after_key is not None:
        anchor_us = datetime_to_us(window.after_key[0])
        quoted_row_id = quote_tdengine_str(str(window.after_key[1]))
        conditions.append(
            f"(ts < {anchor_us} OR "
            f"(ts = {anchor_us} AND row_id < {quoted_row_id}))"
        )
    if window.past_key is not None:
        anchor_us = datetime_to_us(window.past_key[0])
        quoted_row_id = quote_tdengine_str(str(window.past_key[1]))
        conditions.append(
            f"(ts > {anchor_us} OR "
            f"(ts = {anchor_us} AND row_id > {quoted_row_id}))"
        )
    return f" WHERE {' AND '.join(conditions)}" if conditions else ""


def scan_window_where(window: RecordWindow) -> str:
    """将扫描窗口编译为纯时间戳范围可下推的索引友好 WHERE 子句。

    Args: window。
    """
    conditions = _base_time_and_scalar_clauses(window)
    if window.after_key is not None:
        conditions.append(f"ts <= {datetime_to_us(window.after_key[0])}")
    if window.past_key is not None:
        conditions.append(f"ts >= {datetime_to_us(window.past_key[0])}")
    return f" WHERE {' AND '.join(conditions)}" if conditions else ""


def scalar_where_clauses(window: RecordWindow) -> list[str]:
    """提取 RecordWindow 中与具体时间戳无关的标量筛选条件列表。

    Args: window。
    """
    conditions: list[str] = []
    if window.exclude_row_id is not None:
        conditions.append(
            f"row_id != {quote_tdengine_str(str(window.exclude_row_id))}"
        )
    if window.has_overrides:
        conditions.append("has_overrides = true")
    if window.sources:
        quoted = ", ".join(
            quote_tdengine_str(source) for source in window.sources
        )
        conditions.append(f"source IN ({quoted})")
    return conditions


def composite_bound(
    key: tuple[datetime, uuid.UUID] | None,
) -> CompositeBound | None:
    """将复合主键游标规整为微秒时间戳与字符串行标识元组。Args: key。"""
    if key is None:
        return None
    return (datetime_to_us(key[0]), str(key[1]))


def passes_composite_bounds(
    ts_us: int,
    row_id_text: str,
    after_bound: CompositeBound | None,
    past_bound: CompositeBound | None,
) -> bool:
    """校验单行复合主键是否严格落在上下游标开区间之内。

    Args: ts_us, row_id_text, after_bound, past_bound。
    """
    pair = (ts_us, row_id_text)
    if after_bound is not None and not (pair < after_bound):
        return False
    return not (past_bound is not None and not (pair > past_bound))


def merge_incoming_collected(
    rows: Sequence[CollectedRow],
) -> dict[tuple[int, str], CollectedRow]:
    """按主键归并同批次中可能重复出现的采集聚合行。Args: rows。"""
    deduped: dict[tuple[int, str], CollectedRow] = {}
    for row in rows:
        key = (datetime_to_us(row.ts), str(row.row_id))
        prior = deduped.get(key)
        if prior is None:
            deduped[key] = row
        else:
            deduped[key] = CollectedRow(
                ts=row.ts,
                row_id=row.row_id,
                values={**prior.values, **row.values},
                samples={**prior.samples, **row.samples},
            )
    return deduped


def raw_tuple_from_record(record: DatasetRecord) -> RawRecordTuple:
    """将 ORM 台账记录对象编码为 STMT2 写入载体。Args: record。"""
    now = utcnow()
    created = ensure_datetime(record.created_at, now)
    updated = ensure_datetime(record.updated_at, created)
    encoded = encode_payload(
        RecordPayload(
            values=dict(record.values_json),
            overrides=record.overrides_json,
            computed=record.computed_json,
            compute_error=record.compute_error,
            samples=record.samples_json,
        )
    )
    return RawRecordTuple(
        ts_us=datetime_to_us(record.ts),
        row_id=str(record.row_id),
        payload=encoded,
        has_overrides=record.overrides_json is not None,
        source=record.source,
        created_by=record.created_by,
        created_by_name=record.created_by_name,
        created_at_us=datetime_to_us(created),
        updated_at_us=datetime_to_us(updated),
    )


def raw_tuple_from_row_tuple(row: RecordRowTuple) -> RawRecordTuple:
    """将九列原生记录元组转换为可直接无损回插的 STMT2 载体。Args: row。"""
    raw_payload = row[2]
    if isinstance(raw_payload, bytes):
        payload_bytes = raw_payload
    elif isinstance(raw_payload, bytearray):
        payload_bytes = bytes(raw_payload)
    elif isinstance(raw_payload, memoryview):
        payload_bytes = raw_payload.tobytes()
    else:
        payload_bytes = b""
    raw_source = row[4]
    return RawRecordTuple(
        ts_us=datetime_to_us(parse_tdengine_timestamp(row[0])),
        row_id=str(row[1]),
        payload=payload_bytes,
        has_overrides=bool(row[3]),
        source="" if raw_source is None else str(raw_source),
        created_by=optional_str(row[5]),
        created_by_name=optional_str(row[6]),
        created_at_us=datetime_to_us(parse_tdengine_timestamp(row[7])),
        updated_at_us=datetime_to_us(parse_tdengine_timestamp(row[8])),
    )


def record_from_tuple(
    table_id: uuid.UUID, row: RecordRowTuple, *, offset: int = 0
) -> DatasetRecord:
    """将普通查询或 LAST_ROW 元组解码为瞬态 DatasetRecord 实例。

    Args: table_id, row, offset。
    """
    payload = decode_payload(row[offset + 2])
    raw_source = row[offset + 4]
    return DatasetRecord(
        table_id=table_id,
        ts=parse_tdengine_timestamp(row[offset]),
        row_id=uuid.UUID(str(row[offset + 1])),
        values_json=payload.values,
        overrides_json=payload.overrides,
        computed_json=payload.computed,
        compute_error=payload.compute_error,
        samples_json=payload.samples,
        source="" if raw_source is None else str(raw_source),
        created_by=optional_str(row[offset + 5]),
        created_by_name=optional_str(row[offset + 6]),
        created_at=parse_tdengine_timestamp(row[offset + 7]),
        updated_at=parse_tdengine_timestamp(row[offset + 8]),
    )


def ensure_datetime(value: object, fallback: datetime) -> datetime:
    """将可能未初始化的时间戳字段规整为 UTC 时间对象。Args: value, fallback。"""
    return to_utc(value) if isinstance(value, datetime) else fallback


def optional_str(value: object) -> str | None:
    """将可选列值规整为字符串或空值。Args: value。"""
    return value if isinstance(value, str) else None


def as_int(value: object) -> int:
    """将计数字段收敛为整数，空值返回零。Args: value。"""
    if type(value) is int:
        return value
    if isinstance(value, bool) or not isinstance(value, int | float):
        return 0
    return int(value)


def _base_time_and_scalar_clauses(window: RecordWindow) -> list[str]:
    """提取 RecordWindow 中的基础时间边界与标量过滤子句。Args: window。"""
    conditions: list[str] = []
    if window.since is not None:
        conditions.append(f"ts >= {datetime_to_us(window.since)}")
    if window.until is not None:
        conditions.append(f"ts <= {datetime_to_us(window.until)}")
    if window.after is not None:
        conditions.append(f"ts > {datetime_to_us(window.after)}")
    if window.before is not None:
        conditions.append(f"ts < {datetime_to_us(window.before)}")
    conditions.extend(scalar_where_clauses(window))
    return conditions
