"""提供台账记录的数据访问能力。"""

import asyncio
import uuid
from collections.abc import Sequence
from dataclasses import replace
from datetime import datetime, timedelta
from typing import Any, cast

from sqlalchemy import (
    ARRAY,
    ColumnElement,
    CursorResult,
    Select,
    Text,
    any_,
    case,
    delete,
    func,
    literal,
    null,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from lib.db import CrudBase, classify_db_error, dialect_name_of
from platform_server.apps.dataset.crud.session_route import (
    record_session_of,
    record_store_of,
)
from platform_server.apps.dataset.crud.store import (
    CollectedRow,
    PickedRow,
    RecordWindow,
)
from platform_server.apps.dataset.crud.whole_stats import read_whole_stats
from platform_server.apps.dataset.errors import DatasetRecordSlotTaken
from platform_server.apps.dataset.formula.context import (
    WholeStats as WholeStatsRow,
)
from platform_server.apps.dataset.models import DatasetRecord

# 最新优先的记录排序规则
NEWEST_FIRST = (DatasetRecord.ts.desc(), DatasetRecord.row_id.desc())


def _by_identity(
    table_id: uuid.UUID, row_id: uuid.UUID
) -> Select[tuple[DatasetRecord]]:
    """按台账与行标识限定记录查询范围。Args: table_id, row_id。"""
    return select(DatasetRecord).where(
        DatasetRecord.table_id == table_id,
        DatasetRecord.row_id == row_id,
    )


# 最早优先的记录排序规则
OLDEST_FIRST = (DatasetRecord.ts.asc(), DatasetRecord.row_id.asc())
SCAN_PAGE_ROWS = 250  # 单次分页读取的最大行数

COLLECT_SOURCE = "collect"  # 采集写入记录的来源标识
_EMPTY_JSONB = text("'{}'::jsonb")  # 空对象默认值
DELETE_BATCH_WINDOW = timedelta(days=7)  # 删表清行的单批时间跨度
DELETE_STATEMENT_TIMEOUT = "30s"  # 删表清行单条语句超时
_RECORD_KEY = "pk_dataset_records"  # 数据行主键约束名


class RecordCrud(CrudBase[DatasetRecord]):
    """管理台账记录的数据访问。"""

    def __init__(self) -> None:
        """初始化台账记录数据访问实例。"""
        super().__init__(DatasetRecord)

    def add(
        self, session: AsyncSession, entity: DatasetRecord
    ) -> DatasetRecord:
        """将新记录加入时序库会话。Args: session, entity。"""
        record_session_of(session).add(entity)
        return entity

    async def insert_one(
        self, session: AsyncSession, record: DatasetRecord
    ) -> None:
        """持久化新增单条记录并将主键冲突转换为槽位占用错误。

        Args: session, record。
        """
        store = record_store_of(session)
        if store is not None:
            await store.insert_one(record)
            return
        record_session = record_session_of(session)
        record_session.add(record)
        try:
            await record_session.flush()
        except IntegrityError as error:
            classified = classify_db_error(
                error, dialect_name=dialect_name_of(record_session)
            )
            name = classified.constraint_name
            if not (isinstance(name, str) and name.endswith(_RECORD_KEY)):
                raise
            raise DatasetRecordSlotTaken(
                "这个时段刚有人录入，请刷新后再试"
            ) from error

    async def save_one(
        self, session: AsyncSession, record: DatasetRecord
    ) -> None:
        """显式持久化单条台账记录的原位修改。Args: session, record。"""
        store = record_store_of(session)
        if store is not None:
            await store.save_one(record)
            return
        await record_session_of(session).flush()

    async def save_many(
        self, session: AsyncSession, records: Sequence[DatasetRecord]
    ) -> None:
        """显式批量持久化多条台账记录的修改。Args: session, records。"""
        if not records:
            return
        store = record_store_of(session)
        if store is not None:
            await store.save_many(records)
            return
        await record_session_of(session).flush()

    async def has_rows(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> bool:
        """判断指定台账下是否存在记录。

        Args: session, table_id。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.has_rows(table_id)
        session = record_session_of(session)
        rows = await session.execute(
            select(DatasetRecord.row_id)
            .where(DatasetRecord.table_id == table_id)
            .limit(1)
        )
        return rows.first() is not None

    async def count_by_table(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> int:
        """统计指定台账下的记录总数。

        Args: session, table_id。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.count_by_table(table_id)
        session = record_session_of(session)
        rows = await session.execute(
            select(func.count())
            .select_from(DatasetRecord)
            .where(DatasetRecord.table_id == table_id)
        )
        return int(rows.scalar_one())

    async def delete_by_table(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> int:
        """分批删除指定台账的全部记录并返回删除条数。

        Args: session, table_id。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.delete_by_table(table_id)
        session = record_session_of(session)
        cursor = await self._oldest_ts(session, table_id)
        if cursor is None:
            return 0
        if _is_postgresql(session):
            timeout_sql = (
                f"SET LOCAL statement_timeout = '{DELETE_STATEMENT_TIMEOUT}'"
            )
            await session.execute(text(timeout_sql))
        deleted = 0
        while cursor is not None:
            stop = _next_window_end(cursor)
            deleted += await self._delete_slice(
                session, table_id=table_id, start=cursor, stop=stop
            )
            if stop is None:
                break
            await asyncio.sleep(0)
            cursor = await self._oldest_ts(session, table_id, since=stop)
        return deleted

    async def _oldest_ts(
        self,
        session: AsyncSession,
        table_id: uuid.UUID,
        *,
        since: datetime | None = None,
    ) -> datetime | None:
        """获取指定时刻起该台账最早一条记录的时间戳。

        Args: session, table_id, since。
        """
        statement = select(DatasetRecord.ts).where(
            DatasetRecord.table_id == table_id
        )
        if since is not None:
            statement = statement.where(DatasetRecord.ts >= since)
        rows = await session.execute(
            statement.order_by(DatasetRecord.ts.asc()).limit(1)
        )
        return rows.scalars().first()

    async def _delete_slice(
        self,
        session: AsyncSession,
        *,
        table_id: uuid.UUID,
        start: datetime,
        stop: datetime | None,
    ) -> int:
        """删除指定左闭右开时间窗内的台账记录并返回删除条数。

        Args: session, table_id, start, stop。
        """
        statement = delete(DatasetRecord).where(
            DatasetRecord.table_id == table_id,
            DatasetRecord.ts >= start,
        )
        if stop is not None:
            statement = statement.where(DatasetRecord.ts < stop)
        result = await session.execute(statement)
        return max(0, cast("CursorResult[Any]", result).rowcount)

    async def get_one(
        self,
        session: AsyncSession,
        *,
        table_id: uuid.UUID,
        row_id: uuid.UUID,
        ts: datetime | None,
    ) -> DatasetRecord | None:
        """按台账、行标识及可选时间戳获取单条记录。

        Args: session, table_id, row_id, ts。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.get_one(table_id=table_id, row_id=row_id, ts=ts)
        session = record_session_of(session)
        statement = _by_identity(table_id, row_id)
        if ts is not None:
            statement = statement.where(DatasetRecord.ts == ts)
        rows = await session.execute(statement.limit(1))
        return rows.scalars().first()

    async def legacy_matches(
        self,
        session: AsyncSession,
        *,
        table_id: uuid.UUID,
        row_id: uuid.UUID,
        millisecond: datetime | None,
    ) -> Sequence[DatasetRecord]:
        """按行标识与可选毫秒时间查找最多两条候选记录。

        Args: session, table_id, row_id, millisecond。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.legacy_matches(
                table_id=table_id, row_id=row_id, millisecond=millisecond
            )
        session = record_session_of(session)
        statement = _by_identity(table_id, row_id)
        if millisecond is not None:
            end = millisecond.replace(microsecond=millisecond.microsecond + 999)
            statement = statement.where(
                DatasetRecord.ts.between(millisecond, end)
            )
        rows = await session.scalars(statement.limit(2))
        return rows.all()

    async def latest(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> DatasetRecord | None:
        """获取指定台账的最新一条记录。

        Args: session, table_id。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.latest(table_id)
        session = record_session_of(session)
        rows = await session.execute(
            select(DatasetRecord)
            .where(DatasetRecord.table_id == table_id)
            .order_by(*NEWEST_FIRST)
            .limit(1)
        )
        return rows.scalars().first()

    async def latest_by_tables(
        self, session: AsyncSession, table_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, DatasetRecord]:
        """按台账标识批量获取各台账的最新一条记录。

        Args: session, table_ids。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.latest_by_tables(table_ids)
        session = record_session_of(session)
        unique = list(dict.fromkeys(table_ids))
        if not unique:
            return {}
        if _is_postgresql(session):
            lateral = text(
                "SELECT r.table_id, r.ts, r.row_id, r.values_json, "
                "r.overrides_json, r.computed_json, r.compute_error, "
                "r.samples_json, r.source, r.created_by, r.created_by_name, "
                "r.created_at, r.updated_at "
                "FROM unnest(CAST(:table_ids AS uuid[])) AS req(table_id) "
                "CROSS JOIN LATERAL ("
                "  SELECT dr.* FROM platform.dataset_records dr "
                "  WHERE dr.table_id = req.table_id "
                "  ORDER BY dr.ts DESC, dr.row_id DESC LIMIT 1"
                ") AS r"
            )
            rows = await session.scalars(
                select(DatasetRecord).from_statement(lateral),
                {"table_ids": unique},
            )
            return {row.table_id: row for row in rows.all()}
        found: dict[uuid.UUID, DatasetRecord] = {}
        for table_id in unique:
            record = await self.latest(session, table_id)
            if record is not None:
                found[table_id] = record
        return found

    async def scan_newest(
        self, session: AsyncSession, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按窗口倒序扫描至多超出上限一行的最新记录。

        Args: session, window, limit。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.scan_newest(window=window, limit=limit)
        return await _scan_paged(
            record_session_of(session),
            window=window,
            wanted=limit + 1,
            is_newest_first=True,
        )

    async def scan_newest_picked(
        self,
        session: AsyncSession,
        *,
        window: RecordWindow,
        keys: Sequence[str],
        limit: int,
    ) -> list[PickedRow]:
        """按窗口倒序扫描指定列的最新记录。

        Args: session, window, keys, limit。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.scan_newest_picked(
                window=window, keys=keys, limit=limit
            )
        session = record_session_of(session)
        wanted = literal(sorted(set(keys)), ARRAY(Text()))
        statement = window.narrow(
            select(
                DatasetRecord.ts,
                _picked(DatasetRecord.values_json, wanted),
                _picked(DatasetRecord.overrides_json, wanted),
                _picked(DatasetRecord.computed_json, wanted),
            )
        )
        rows = await session.execute(
            statement.order_by(*NEWEST_FIRST).limit(limit + 1)
        )
        return [
            PickedRow(
                ts=ts, values=values, overrides=overrides, computed=computed
            )
            for ts, values, overrides, computed in rows.tuples().all()
        ]

    async def scan_oldest(
        self, session: AsyncSession, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按窗口正序扫描至多超出上限一行的最早记录。

        Args: session, window, limit。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.scan_oldest(window=window, limit=limit)
        return await _scan_paged(
            record_session_of(session),
            window=window,
            wanted=limit + 1,
            is_newest_first=False,
        )

    async def has_rows_in(
        self, session: AsyncSession, window: RecordWindow
    ) -> bool:
        """判断窗口范围内是否存在记录。Args: session, window。"""
        store = record_store_of(session)
        if store is not None:
            return await store.has_rows_in(window)
        session = record_session_of(session)
        query = window.narrow(select(DatasetRecord.row_id)).limit(1)
        return await session.scalar(query) is not None

    async def has_rows_after(
        self,
        session: AsyncSession,
        *,
        table_id: uuid.UUID,
        ts: datetime,
        exclude_row_id: uuid.UUID | None = None,
    ) -> bool:
        """判断指定时刻之后是否存在其他记录。

        Args: session, table_id, ts, exclude_row_id。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.has_rows_after(
                table_id=table_id, ts=ts, exclude_row_id=exclude_row_id
            )
        session = record_session_of(session)
        statement = select(DatasetRecord.row_id).where(
            DatasetRecord.table_id == table_id, DatasetRecord.ts > ts
        )
        if exclude_row_id is not None:
            statement = statement.where(DatasetRecord.row_id != exclude_row_id)
        rows = await session.execute(statement.limit(1))
        return rows.first() is not None

    async def has_other_rows(
        self, session: AsyncSession, *, table_id: uuid.UUID, row_id: uuid.UUID
    ) -> bool:
        """判断台账中是否存在除指定行以外的其他记录。

        Args: session, table_id, row_id。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.has_other_rows(table_id=table_id, row_id=row_id)
        session = record_session_of(session)
        rows = await session.execute(
            select(DatasetRecord.row_id)
            .where(
                DatasetRecord.table_id == table_id,
                DatasetRecord.row_id != row_id,
            )
            .limit(1)
        )
        return rows.first() is not None

    async def list_before(
        self,
        session: AsyncSession,
        *,
        window: RecordWindow,
        limit: int,
    ) -> list[DatasetRecord]:
        """按时间倒序获取窗口内最靠后的若干条记录。

        Args: session, window, limit。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.list_before(window=window, limit=limit)
        session = record_session_of(session)
        rows = await session.execute(
            window.narrow(select(DatasetRecord))
            .order_by(*NEWEST_FIRST)
            .limit(limit)
        )
        return list(rows.scalars().all())

    async def whole_stats(
        self,
        session: AsyncSession,
        *,
        table_id: uuid.UUID,
        keys: Sequence[str],
        exclude_row_id: uuid.UUID | None = None,
    ) -> dict[str, WholeStatsRow]:
        """计算指定列在整张台账上的聚合统计底数。

        Args: session, table_id, keys, exclude_row_id。
        """
        store = record_store_of(session)
        if store is not None:
            return await store.whole_stats(
                table_id=table_id, keys=keys, exclude_row_id=exclude_row_id
            )
        return await read_whole_stats(
            record_session_of(session), table_id, keys, exclude_row_id
        )

    async def upsert_collected(
        self,
        session: AsyncSession,
        *,
        table_id: uuid.UUID,
        rows: Sequence[CollectedRow],
        manual_keys: Sequence[str],
    ) -> None:
        """幂等写入一批采集记录并保留既有人工值与修正层。

        Args: session, table_id, rows, manual_keys。
        """
        if not rows:
            return
        store = record_store_of(session)
        if store is not None:
            await store.upsert_collected(
                table_id=table_id, rows=rows, manual_keys=manual_keys
            )
            return
        session = record_session_of(session)
        statement = insert(DatasetRecord).values(
            [_collected_values(table_id, row) for row in rows]
        )
        excluded = statement.excluded
        removed = literal(sorted(manual_keys), ARRAY(Text()))
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=[
                    DatasetRecord.table_id,
                    DatasetRecord.ts,
                    DatasetRecord.row_id,
                ],
                set_={
                    "values_json": DatasetRecord.values_json.op("||")(
                        excluded.values_json.op("-")(removed)
                    ),
                    "samples_json": func.coalesce(
                        DatasetRecord.samples_json, _EMPTY_JSONB
                    ).op("||")(
                        func.coalesce(excluded.samples_json, _EMPTY_JSONB)
                    ),
                    "updated_at": func.now(),
                },
            )
        )

    async def delete_one(
        self, session: AsyncSession, record: DatasetRecord
    ) -> None:
        """删除指定的单条台账记录。

        Args: session, record。
        """
        store = record_store_of(session)
        if store is not None:
            await store.delete_one(record)
            return
        session = record_session_of(session)
        await session.execute(
            delete(DatasetRecord).where(
                DatasetRecord.table_id == record.table_id,
                DatasetRecord.ts == record.ts,
                DatasetRecord.row_id == record.row_id,
            )
        )


def _picked(
    column: InstrumentedAttribute[Any], keys: ColumnElement[Any]
) -> ColumnElement[dict[str, Any] | None]:
    """从记录分层对象中提取指定键集合的子集。

    Args: column, keys。
    """
    cells = func.jsonb_each(column).table_valued("key", "value")
    picked = (
        select(func.jsonb_object_agg(cells.c.key, cells.c.value))
        .where(cells.c.key == any_(keys))
        .scalar_subquery()
    )
    return case(
        (func.jsonb_typeof(column) == "object", picked),
        else_=null(),
    ).cast(JSONB)


async def _scan_paged(
    session: AsyncSession,
    *,
    window: RecordWindow,
    wanted: int,
    is_newest_first: bool,
) -> list[DatasetRecord]:
    """按指定方向分批扫描并收集指定数量的记录。

    Args: session, window, wanted, is_newest_first。
    """
    order = NEWEST_FIRST if is_newest_first else OLDEST_FIRST
    rows: list[DatasetRecord] = []
    page_window = window
    while len(rows) < wanted:
        size = min(SCAN_PAGE_ROWS, wanted - len(rows))
        result = await session.execute(
            page_window.narrow(select(DatasetRecord))
            .order_by(*order)
            .limit(size)
        )
        page = list(result.scalars().all())
        rows.extend(page)
        if len(page) < size:
            break
        anchor = (page[-1].ts, page[-1].row_id)
        page_window = (
            replace(page_window, after_key=anchor)
            if is_newest_first
            else replace(page_window, past_key=anchor)
        )
    return rows


def _collected_values(table_id: uuid.UUID, row: CollectedRow) -> dict[str, Any]:
    """构造采集记录的写入字段映射。

    Args: table_id, row。
    """
    return {
        "table_id": table_id,
        "ts": row.ts,
        "row_id": row.row_id,
        "values_json": row.values,
        "samples_json": row.samples,
        "source": COLLECT_SOURCE,
    }


def _next_window_end(start: datetime) -> datetime | None:
    """计算下一删除批窗口上界，溢出时返回空。Args: start。"""
    try:
        return start + DELETE_BATCH_WINDOW
    except OverflowError:
        return None


def _is_postgresql(session: AsyncSession) -> bool:
    """判断当前会话是否连接目标关系库。Args: session。"""
    bind = session.sync_session.bind
    return bind is not None and bind.dialect.name == "postgresql"


record_crud = RecordCrud()
