"""提供基于 TDengine 超级表与复合主键的台账记录全生命周期存储实现。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import datetime

from lib.db import (
    TDENGINE_CAPABILITIES,
    AsyncTdengineClient,
    TdengineColumnParam,
    TdengineError,
    TdengineStmt2Batch,
    TdengineTagParam,
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
    quote_tdengine_str,
)
from lib.utils.timeutils import to_utc, utcnow
from platform_server.apps.dataset.crud.store import (
    CollectedRow,
    PickedRow,
    RecordWindow,
)
from platform_server.apps.dataset.crud.tdengine_payload import (
    decode_payload_layers,
    pick_keys,
)
from platform_server.apps.dataset.crud.tdengine_record_codec import (
    RawRecordTuple,
    RecordRowTuple,
    as_int,
    ensure_datetime,
    merge_incoming_collected,
    raw_tuple_from_record,
    raw_tuple_from_row_tuple,
    record_from_tuple,
    window_where,
)
from platform_server.apps.dataset.crud.tdengine_record_scan import (
    scan_ordered_tuples,
)
from platform_server.apps.dataset.crud.tdengine_whole_stats import (
    read_tdengine_whole_stats,
)
from platform_server.apps.dataset.errors import DatasetRecordSlotTaken
from platform_server.apps.dataset.formula.context import (
    WholeStats as WholeStatsRow,
)
from platform_server.apps.dataset.models import DatasetRecord
from timeseries import TDENGINE_DATASET_RECORDS_STABLE, dataset_subtable_name

COLLECT_SOURCE = "collect"  # 采集写入记录来源标识
LATEST_BATCH_SIZE = 200  # 批量最新值查询单片最大子表数
SCAN_PAGE_ROWS = 1000  # 键集分页扫描单页最大行数
_LEGACY_MS_SPAN_US = 999  # 毫秒范围查询尾微秒偏移量

_STABLE_SQL = quote_tdengine_ident(  # 台账记录超级表引用名
    TDENGINE_DATASET_RECORDS_STABLE
)
_STMT2_INSERT_SQL = (  # 台账记录多子表批量写入模板
    f"INSERT INTO ? USING {_STABLE_SQL} TAGS (?) "  # noqa: S608
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
)
_RECORD_COLUMNS = (  # 台账记录全部数据列清单
    "ts, row_id, payload, has_overrides, source, "
    "created_by, created_by_name, created_at, updated_at"
)
_PICKED_COLUMNS = "ts, row_id, payload"  # 抽列扫描最小列清单


class TdengineRecordStore:
    """基于 TDengine 一台账一子表模型的台账记录存储引擎。"""

    def __init__(
        self,
        client: AsyncTdengineClient,
        *,
        max_batch_rows: int = TDENGINE_CAPABILITIES.max_batch_rows,
    ) -> None:
        """初始化台账记录存储引擎实例。Args: client, max_batch_rows。"""
        self._client = client
        self._max_batch_rows = max(
            1, min(max_batch_rows, TDENGINE_CAPABILITIES.max_batch_rows)
        )

    async def insert_one(self, record: DatasetRecord) -> None:
        """校验主键槽位未占用后写入新台账记录，冲突时抛出槽位占用异常。

        Args: record。
        """
        subtable = quote_tdengine_ident(dataset_subtable_name(record.table_id))
        ts_us = datetime_to_us(record.ts)
        quoted_row_id = quote_tdengine_str(str(record.row_id))
        existing = await self._query_allow_missing(
            f"SELECT row_id FROM {subtable} "  # noqa: S608
            f"WHERE ts = {ts_us} AND row_id = {quoted_row_id} LIMIT 1"
        )
        if existing:
            raise DatasetRecordSlotTaken("这个时段刚有人录入，请刷新后再试")
        now = utcnow()
        record.ts = to_utc(record.ts)
        record.created_at = ensure_datetime(record.created_at, now)
        record.updated_at = ensure_datetime(
            record.updated_at, record.created_at
        )
        await self._write_records(record.table_id, (record,))

    async def save_one(self, record: DatasetRecord) -> None:
        """刷新修改时刻并覆盖写入单条台账记录。Args: record。"""
        now = utcnow()
        record.ts = to_utc(record.ts)
        record.created_at = ensure_datetime(record.created_at, now)
        record.updated_at = now
        await self._write_records(record.table_id, (record,))

    async def save_many(self, records: Sequence[DatasetRecord]) -> None:
        """按台账分组批量刷新修改时刻并分片覆盖写入多条记录。Args: records。"""
        if not records:
            return
        now = utcnow()
        grouped: dict[uuid.UUID, list[DatasetRecord]] = {}
        for record in records:
            record.ts = to_utc(record.ts)
            record.created_at = ensure_datetime(record.created_at, now)
            record.updated_at = now
            grouped.setdefault(record.table_id, []).append(record)
        for table_id, items in grouped.items():
            await self._write_records(table_id, items)

    async def has_rows(self, table_id: uuid.UUID) -> bool:
        """探测台账子表是否存在至少一条记录。Args: table_id。"""
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        rows = await self._query_allow_missing(
            f"SELECT row_id FROM {subtable} LIMIT 1"  # noqa: S608
        )
        return bool(rows)

    async def count_by_table(self, table_id: uuid.UUID) -> int:
        """统计台账子表的总记录条数。Args: table_id。"""
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        rows = await self._query_allow_missing(
            f"SELECT COUNT(*) AS cnt FROM {subtable}"  # noqa: S608
        )
        return as_int(rows[0][0]) if rows else 0

    async def delete_by_table(self, table_id: uuid.UUID) -> int:
        """统计记录数后直接删除台账子表并返回已清除行数。Args: table_id。"""
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        try:
            _columns, rows = await self._client.query_rows(
                f"SELECT COUNT(*) AS cnt FROM {subtable}"  # noqa: S608
            )
        except TdengineError as error:
            if error.is_table_not_found:
                return 0
            raise
        count = as_int(rows[0][0]) if rows else 0
        await self._client.execute(f"DROP TABLE IF EXISTS {subtable}")
        return count

    async def delete_one(self, record: DatasetRecord) -> None:
        """精确删除单条记录并无损回插同微秒的其余同伴记录。Args: record。"""
        subtable = quote_tdengine_ident(dataset_subtable_name(record.table_id))
        ts_us = datetime_to_us(record.ts)
        peers = await self._query_allow_missing(
            f"SELECT {_RECORD_COLUMNS} FROM {subtable} "  # noqa: S608
            f"WHERE ts = {ts_us}"
        )
        if not peers:
            return
        target_row_id = str(record.row_id)
        if not any(str(row[1]) == target_row_id for row in peers):
            return
        survivors = [
            raw_tuple_from_row_tuple(row)
            for row in peers
            if str(row[1]) != target_row_id
        ]
        await self._client.execute(
            f"DELETE FROM {subtable} WHERE ts = {ts_us}"  # noqa: S608
        )
        if survivors:
            await self._write_raw_tuples(record.table_id, survivors)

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
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        conditions = [f"row_id = {quote_tdengine_str(str(row_id))}"]
        if ts is not None:
            conditions.insert(0, f"ts = {datetime_to_us(ts)}")
        rows = await self._query_allow_missing(
            f"SELECT {_RECORD_COLUMNS} FROM {subtable} "  # noqa: S608
            f"WHERE {' AND '.join(conditions)} LIMIT 1"
        )
        return record_from_tuple(table_id, rows[0]) if rows else None

    async def legacy_matches(
        self,
        *,
        table_id: uuid.UUID,
        row_id: uuid.UUID,
        millisecond: datetime | None,
    ) -> Sequence[DatasetRecord]:
        """按行标识及可选毫秒时间窗口查询最多两条候选记录。

        Args: table_id, row_id, millisecond。
        """
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        conditions = [f"row_id = {quote_tdengine_str(str(row_id))}"]
        if millisecond is not None:
            start_us = datetime_to_us(millisecond)
            end_us = start_us + _LEGACY_MS_SPAN_US
            conditions.insert(0, f"ts >= {start_us} AND ts <= {end_us}")
        rows = await self._query_allow_missing(
            f"SELECT {_RECORD_COLUMNS} FROM {subtable} "  # noqa: S608
            f"WHERE {' AND '.join(conditions)} LIMIT 2"
        )
        return [record_from_tuple(table_id, row) for row in rows]

    async def latest(self, table_id: uuid.UUID) -> DatasetRecord | None:
        """通过 LAST_ROW 直查指定台账最新一条记录。Args: table_id。"""
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        rows = await self._query_allow_missing(
            f"SELECT LAST_ROW({_RECORD_COLUMNS}) FROM {subtable}"  # noqa: S608
        )
        return record_from_tuple(table_id, rows[0]) if rows else None

    async def latest_by_tables(
        self, table_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, DatasetRecord]:
        """通过超级表分区查询批量读取多张台账各自最新一条记录。

        Args: table_ids。
        """
        unique = list(dict.fromkeys(table_ids))
        if not unique:
            return {}
        found: dict[uuid.UUID, DatasetRecord] = {}
        for offset in range(0, len(unique), LATEST_BATCH_SIZE):
            chunk = unique[offset : offset + LATEST_BATCH_SIZE]
            by_subtable = {
                dataset_subtable_name(table_id): table_id for table_id in chunk
            }
            quoted_tables = ", ".join(
                quote_tdengine_str(name) for name in by_subtable
            )
            sql = (
                f"SELECT tbname, LAST_ROW({_RECORD_COLUMNS}) "  # noqa: S608
                f"FROM {_STABLE_SQL} "
                f"WHERE tbname IN ({quoted_tables}) PARTITION BY tbname"
            )
            _columns, rows = await self._client.query_rows(sql)
            for row in rows:
                table_id = by_subtable.get(str(row[0]))
                if table_id is not None:
                    found[table_id] = record_from_tuple(table_id, row, offset=1)
        return found

    async def scan_newest(
        self, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按窗口条件倒序键集分页扫描至多 limit + 1 条最新记录。

        Args: window, limit。
        """
        if limit < 0:
            return []
        return await self._scan_records(
            window=window, wanted=limit + 1, is_newest_first=True
        )

    async def scan_oldest(
        self, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按窗口条件正序键集分页扫描至多 limit + 1 条最早记录。

        Args: window, limit。
        """
        if limit < 0:
            return []
        return await self._scan_records(
            window=window, wanted=limit + 1, is_newest_first=False
        )

    async def scan_newest_picked(
        self,
        *,
        window: RecordWindow,
        keys: Sequence[str],
        limit: int,
    ) -> list[PickedRow]:
        """按窗口倒序扫描并仅投影指定列，避免构造完整 ORM 记录。

        Args: window, keys, limit。
        """
        if limit < 0:
            return []
        key_set = frozenset(keys)
        subtable = quote_tdengine_ident(dataset_subtable_name(window.table_id))
        rows = await scan_ordered_tuples(
            self._query_allow_missing,
            subtable=subtable,
            columns_sql=_PICKED_COLUMNS,
            window=window,
            wanted=limit + 1,
            page_rows=SCAN_PAGE_ROWS,
            is_newest_first=True,
        )
        found: list[PickedRow] = []
        for row in rows:
            values, overrides, computed = decode_payload_layers(row[2])
            found.append(
                PickedRow(
                    ts=parse_tdengine_timestamp(row[0]),
                    values=pick_keys(values, key_set),
                    overrides=pick_keys(overrides, key_set),
                    computed=pick_keys(computed, key_set),
                )
            )
        return found

    async def has_rows_in(self, window: RecordWindow) -> bool:
        """判断指定窗口过滤范围内是否存在记录。Args: window。"""
        subtable = quote_tdengine_ident(dataset_subtable_name(window.table_id))
        where = window_where(window)
        rows = await self._query_allow_missing(
            f"SELECT row_id FROM {subtable}{where} LIMIT 1"  # noqa: S608
        )
        return bool(rows)

    async def has_rows_after(
        self,
        *,
        table_id: uuid.UUID,
        ts: datetime,
        exclude_row_id: uuid.UUID | None = None,
    ) -> bool:
        """判断指定时刻之后是否存在除排除行外的其他记录。

        Args: table_id, ts, exclude_row_id。
        """
        return await self.has_rows_in(
            RecordWindow(
                table_id=table_id, after=ts, exclude_row_id=exclude_row_id
            )
        )

    async def has_other_rows(
        self, *, table_id: uuid.UUID, row_id: uuid.UUID
    ) -> bool:
        """判断台账子表中是否存在除指定行以外的其他记录。

        Args: table_id, row_id。
        """
        return await self.has_rows_in(
            RecordWindow(table_id=table_id, exclude_row_id=row_id)
        )

    async def list_before(
        self, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按时间倒序读取窗口内最靠后的至多 limit 条记录。

        Args: window, limit。
        """
        if limit <= 0:
            return []
        return await self._scan_records(
            window=window, wanted=limit, is_newest_first=True
        )

    async def whole_stats(
        self,
        *,
        table_id: uuid.UUID,
        keys: Sequence[str],
        exclude_row_id: uuid.UUID | None = None,
    ) -> dict[str, WholeStatsRow]:
        """流式计算台账指定列的整列高精度聚合统计底数。

        Args: table_id, keys, exclude_row_id。
        """
        return await read_tdengine_whole_stats(
            self._client, table_id, keys, exclude_row_id
        )

    async def upsert_collected(
        self,
        *,
        table_id: uuid.UUID,
        rows: Sequence[CollectedRow],
        manual_keys: Sequence[str],
    ) -> None:
        """幂等合并写入采集聚合行，保留人工列、人工修正、公式列与创建元数据。

        Args: table_id, rows, manual_keys。
        """
        if not rows:
            return
        deduped = merge_incoming_collected(rows)
        min_us = min(ts_us for ts_us, _ in deduped)
        max_us = max(ts_us for ts_us, _ in deduped)
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        existing_rows = await self._query_allow_missing(
            f"SELECT {_RECORD_COLUMNS} FROM {subtable} "  # noqa: S608
            f"WHERE ts >= {min_us} AND ts <= {max_us}"
        )
        existing_map: dict[tuple[int, str], DatasetRecord] = {}
        for item in existing_rows:
            record = record_from_tuple(table_id, item)
            existing_map[(datetime_to_us(record.ts), str(record.row_id))] = (
                record
            )
        manual_set = frozenset(manual_keys)
        now = utcnow()
        merged = [
            _merge_collected_one(
                table_id, incoming, existing_map.get(key), manual_set, now
            )
            for key, incoming in deduped.items()
        ]
        await self._write_records(table_id, merged)

    async def oldest_ts(self, table_id: uuid.UUID) -> datetime | None:
        """通过 FIRST(ts) 获取台账子表最早记录时间戳，空表或未建表返回空。

        Args: table_id。
        """
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        rows = await self._query_allow_missing(
            f"SELECT FIRST(ts) AS oldest FROM {subtable}"  # noqa: S608
        )
        if not rows or rows[0][0] is None:
            return None
        return parse_tdengine_timestamp(rows[0][0])

    async def delete_window(
        self,
        *,
        table_id: uuid.UUID,
        from_ts: datetime,
        to_ts: datetime,
    ) -> int:
        """按左闭右开时间窗口删除台账子表过期记录并返回删除行数。

        Args: table_id, from_ts, to_ts。
        """
        from_us = datetime_to_us(from_ts)
        to_us = datetime_to_us(to_ts)
        if from_us >= to_us:
            return 0
        subtable = quote_tdengine_ident(dataset_subtable_name(table_id))
        try:
            return await self._client.execute(
                f"DELETE FROM {subtable} "  # noqa: S608
                f"WHERE ts >= {from_us} AND ts < {to_us}"
            )
        except TdengineError as error:
            if error.is_table_not_found:
                return 0
            raise

    async def chunks_in_span(
        self, *, since: datetime, until: datetime
    ) -> list[str]:
        """返回空分块列表，TDengine 无需 PostgreSQL 分块索引重建。

        Args: since, until。
        """
        del since, until
        return []

    async def reindex_chunk(self, name: str) -> None:
        """空操作占位，TDengine 存储引擎无需手动分块索引重建。Args: name。"""
        del name

    async def _query_allow_missing(self, sql: str) -> list[RecordRowTuple]:
        """执行单子表元组查询并在目标子表尚未创建时优雅返回空列表。

        Args: sql。
        """
        try:
            _columns, rows = await self._client.query_rows(sql)
            return rows
        except TdengineError as error:
            if error.is_table_not_found:
                return []
            raise

    async def _scan_records(
        self,
        *,
        window: RecordWindow,
        wanted: int,
        is_newest_first: bool,
    ) -> list[DatasetRecord]:
        """按指定排序方向单列索引早停扫描并解码台账记录列表。

        Args: window, wanted, is_newest_first。
        """
        subtable = quote_tdengine_ident(dataset_subtable_name(window.table_id))
        rows = await scan_ordered_tuples(
            self._query_allow_missing,
            subtable=subtable,
            columns_sql=_RECORD_COLUMNS,
            window=window,
            wanted=wanted,
            page_rows=SCAN_PAGE_ROWS,
            is_newest_first=is_newest_first,
        )
        return [record_from_tuple(window.table_id, row) for row in rows]

    async def _write_records(
        self, table_id: uuid.UUID, records: Sequence[DatasetRecord]
    ) -> None:
        """将 ORM 记录序列序列化为载荷并通过 STMT2 分批写入目标子表。

        Args: table_id, records。
        """
        raw_rows = [raw_tuple_from_record(record) for record in records]
        await self._write_raw_tuples(table_id, raw_rows)

    async def _write_raw_tuples(
        self, table_id: uuid.UUID, rows: Sequence[RawRecordTuple]
    ) -> None:
        """将规范化记录行按批次容量切片通过 STMT2 写入指定台账子表。

        Args: table_id, rows。
        """
        ordered = sorted(rows, key=lambda item: (item.ts_us, item.row_id))
        subtable = dataset_subtable_name(table_id)
        tag = (TdengineTagParam("varchar", str(table_id)),)
        for offset in range(0, len(ordered), self._max_batch_rows):
            chunk = ordered[offset : offset + self._max_batch_rows]
            batch = TdengineStmt2Batch(
                table_name=subtable,
                tags=tag,
                columns=(
                    TdengineColumnParam(
                        "timestamp_us", [item.ts_us for item in chunk]
                    ),
                    TdengineColumnParam(
                        "varchar", [item.row_id for item in chunk]
                    ),
                    TdengineColumnParam(
                        "varbinary", [item.payload for item in chunk]
                    ),
                    TdengineColumnParam(
                        "bool", [item.has_overrides for item in chunk]
                    ),
                    TdengineColumnParam(
                        "varchar", [item.source for item in chunk]
                    ),
                    TdengineColumnParam(
                        "varchar", [item.created_by for item in chunk]
                    ),
                    TdengineColumnParam(
                        "nchar", [item.created_by_name for item in chunk]
                    ),
                    TdengineColumnParam(
                        "timestamp_us", [item.created_at_us for item in chunk]
                    ),
                    TdengineColumnParam(
                        "timestamp_us", [item.updated_at_us for item in chunk]
                    ),
                ),
            )
            await self._client.stmt2_insert(_STMT2_INSERT_SQL, (batch,))


def _merge_collected_one(
    table_id: uuid.UUID,
    incoming: CollectedRow,
    existing: DatasetRecord | None,
    manual_set: frozenset[str],
    now: datetime,
) -> DatasetRecord:
    """将单条待写入采集记录与既有记录合并，保留人工列与修正及公式层。

    Args: table_id, incoming, existing, manual_set, now。
    """
    if existing is None:
        return DatasetRecord(
            table_id=table_id,
            ts=to_utc(incoming.ts),
            row_id=incoming.row_id,
            values_json=dict(incoming.values),
            overrides_json=None,
            computed_json=None,
            compute_error=None,
            samples_json=dict(incoming.samples),
            source=COLLECT_SOURCE,
            created_by=None,
            created_by_name=None,
            created_at=now,
            updated_at=now,
        )
    existing.values_json = {
        **existing.values_json,
        **{
            column_key: value
            for column_key, value in incoming.values.items()
            if column_key not in manual_set
        },
    }
    existing.samples_json = {
        **(existing.samples_json or {}),
        **(incoming.samples or {}),
    }
    existing.updated_at = now
    return existing
