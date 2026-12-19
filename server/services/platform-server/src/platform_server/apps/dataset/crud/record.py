"""台账行的数据访问。删表时的清行也在这里——超表上没有外键可以级联。

⚠ 凡是按行取的查询都尽量带上 `ts`：它是分区列，带上直接命中 chunk，不带就是
跨 chunk 扫描（docs/DATASET_DESIGN.md §6.1）。
"""

import asyncio
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace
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
    tuple_,
)
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from lib.db import CrudBase
from platform_server.apps.dataset.crud.whole_stats import read_whole_stats
from platform_server.apps.dataset.formula.context import (
    WholeStats as WholeStatsRow,
)
from platform_server.apps.dataset.models import DatasetRecord

# 反扫的排序：最新在前。⚠ 第二键不能省——同一个 ts 上可以有多行（人工补录与
# 采集各一行），只按 ts 排时两次翻页会重复或漏掉其中一行
NEWEST_FIRST = (DatasetRecord.ts.desc(), DatasetRecord.row_id.desc())


def _by_identity(
    table_id: uuid.UUID, row_id: uuid.UUID
) -> Select[tuple[DatasetRecord]]:
    """按台账和行 id 限定候选。Args: table_id, row_id。"""
    return select(DatasetRecord).where(
        DatasetRecord.table_id == table_id,
        DatasetRecord.row_id == row_id,
    )


OLDEST_FIRST = (DatasetRecord.ts.asc(), DatasetRecord.row_id.asc())
# 整行扫描一条语句最多搬多少行。⚠ `statement_timeout` 把结果传回客户端的时间
# 也算在内：一行带着三列 JSON 能有十几 KB，一条语句整搬一天的行跨网就是好几秒，
# 而库里执行只要几毫秒——现象是重算与趋势一律「服务暂时不可用」
SCAN_PAGE_ROWS = 250

# 采集写出的行的来源标记，与 `services/buckets.COLLECT_SOURCE` 同值
COLLECT_SOURCE = "collect"
# 合并 JSONB 时的空底。⚠ 两侧都要 COALESCE：`samples_json` 可空，而 SQL 的
# NULL `||` 任何东西还是 NULL——少一边就是一次采集把整份样本数抹平
_EMPTY_JSONB = text("'{}'::jsonb")
# 强制删表按 chunk 跨度分批清行，7 天与 `dataset_records` 分块宽度一致
DELETE_BATCH_WINDOW = timedelta(days=7)
# 强制删表在单事务内逐批清压缩分块，放宽单条语句预算以免撞上默认 2s 超时
DELETE_STATEMENT_TIMEOUT = "30s"


@dataclass(frozen=True)
class CollectedRow:
    """采集折算出来的一行：桶身份 + 点位聚合值 + 桶内样本数。"""

    ts: datetime
    row_id: uuid.UUID
    values: dict[str, Any]
    samples: dict[str, int]


@dataclass(frozen=True)
class PickedRow:
    """一行里只留下点名那几列的三层原料（缺列即不在场）。"""

    ts: datetime
    values: dict[str, Any] | None
    overrides: dict[str, Any] | None
    computed: dict[str, Any] | None


@dataclass(frozen=True)
class RecordWindow:
    """一次行扫描的边界。

    ⚠ 上下界分成闭区间（`since` / `until`）与开区间（`after` / `before`）两对，
    不合并成一对：时间窗是 `(下界, ts]`、`PREV` 是 `ts < 当前`，而记录列表要的
    是闭区间。差一行不会报错，只会让 `SUM_OVER` 静默多算或少算一条。
    """

    table_id: uuid.UUID
    since: datetime | None = None
    until: datetime | None = None
    after: datetime | None = None
    before: datetime | None = None
    exclude_row_id: uuid.UUID | None = None
    #: 只要有人工修正的行。批量撤销只需要它们，全扫是白扫
    has_overrides: bool = False
    #: 倒序键集翻页的锚点：`(ts, row_id) < 锚点`。⚠ 两个键都要——同一个 ts 上
    #: 可以有多行，只锚 ts 会在翻页时重复或漏掉其中一行
    after_key: tuple[datetime, uuid.UUID] | None = None
    #: 正序键集翻页的锚点：`(ts, row_id) > 锚点`
    past_key: tuple[datetime, uuid.UUID] | None = None
    #: 只要这几种来源的行。⚠ 空元组是「全都要」而不是「一个都不要」：同一个
    #: `ts` 上采集行至多一条，而人工与导入行合法地有多条，混在一起取到的时间
    #: 索引不再唯一（docs/DATASET_DESIGN.md §4.4b）
    sources: tuple[str, ...] = ()

    def narrow[S: Select[Any]](self, statement: S) -> S:
        """把边界叠到一条查询上。

        ⚠ 每条谓词都在判空之后才构造：SQLAlchemy 的比较运算符碰上 `None`
        当场抛 `ArgumentError`，先建再挑是在建的时候就炸。
        Args: statement。
        """
        statement = statement.where(DatasetRecord.table_id == self.table_id)
        if self.since is not None:
            statement = statement.where(DatasetRecord.ts >= self.since)
        if self.until is not None:
            statement = statement.where(DatasetRecord.ts <= self.until)
        if self.after is not None:
            statement = statement.where(DatasetRecord.ts > self.after)
        if self.before is not None:
            statement = statement.where(DatasetRecord.ts < self.before)
        if self.exclude_row_id is not None:
            statement = statement.where(
                DatasetRecord.row_id != self.exclude_row_id
            )
        if self.has_overrides:
            statement = statement.where(
                DatasetRecord.overrides_json.isnot(None)
            )
        if self.after_key is not None:
            statement = statement.where(
                tuple_(DatasetRecord.ts, DatasetRecord.row_id) < self.after_key
            )
        if self.past_key is not None:
            statement = statement.where(
                tuple_(DatasetRecord.ts, DatasetRecord.row_id) > self.past_key
            )
        if self.sources:
            statement = statement.where(DatasetRecord.source.in_(self.sources))
        return statement


class RecordCrud(CrudBase[DatasetRecord]):
    """`dataset_records` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(DatasetRecord)

    async def has_rows(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> bool:
        """一张台账下是否存在历史行，只探一行避免全表 COUNT(*)。

        Args: session, table_id。
        """
        rows = await session.execute(
            select(DatasetRecord.row_id)
            .where(DatasetRecord.table_id == table_id)
            .limit(1)
        )
        return rows.first() is not None

    async def count_by_table(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> int:
        """一张台账下有多少行。

        Args: session, table_id。
        """
        rows = await session.execute(
            select(func.count())
            .select_from(DatasetRecord)
            .where(DatasetRecord.table_id == table_id)
        )
        return int(rows.scalar_one())

    async def delete_by_table(
        self, session: AsyncSession, table_id: uuid.UUID
    ) -> int:
        """按 7 天 `ts` 双边界窗口分批删掉一张台账的全部行，返回实删行数。

        ⚠ 超表上没有指向 `dataset_tables` 的外键，删表不会级联，必须显式清行；
        按 chunk 宽度双边界分批并在 PostgreSQL 事务内放宽 `statement_timeout`，
        避免压缩超表上的整表 DELETE 触发解压超限或语句超时（§4.2、§15.2）。
        Args: session, table_id。
        """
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
        """从 `since` 起该台账最老一行的 `ts`；没有给 None。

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
        """删一个 `[start, stop)` 时间窗内的行，返回实删行数。

        Args: session, table_id, start, stop。
        """
        statement = delete(DatasetRecord).where(
            DatasetRecord.table_id == table_id,
            DatasetRecord.ts >= start,
        )
        if stop is not None:
            statement = statement.where(DatasetRecord.ts < stop)
        result = await session.execute(statement)
        # cast 的理由 —— DML 的 execute 运行期返回 CursorResult，
        # 而 AsyncSession 的静态签名只承诺 Result，`rowcount` 不在其上
        return max(0, cast("CursorResult[Any]", result).rowcount)

    async def get_one(
        self,
        session: AsyncSession,
        *,
        table_id: uuid.UUID,
        row_id: uuid.UUID,
        ts: datetime | None,
    ) -> DatasetRecord | None:
        """按行标识取一行。给了 `ts` 就直接命中分区。

        Args: session, table_id, row_id, ts。
        """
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
        """取最多两个候选，供调用方识别歧义。

        Args: session, table_id, row_id, millisecond。
        """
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
        """最后一行。主键反扫一行就够。

        Args: session, table_id。
        """
        rows = await session.execute(
            select(DatasetRecord)
            .where(DatasetRecord.table_id == table_id)
            .order_by(*NEWEST_FIRST)
            .limit(1)
        )
        return rows.scalars().first()

    async def scan_newest(
        self, session: AsyncSession, *, window: RecordWindow, limit: int
    ) -> list[DatasetRecord]:
        """按时间窗反扫，取最新的 `limit + 1` 行。

        ★ 这是 `:series` 与任何窗口扫描**共用的那一份**取数：多取的那一行只用来
        判断有没有触顶。调用方拿到的是 **ts 倒序**，要正序自己反转。
        Args: session, window, limit。
        """
        return await _scan_paged(
            session, window=window, wanted=limit + 1, is_newest_first=True
        )

    async def scan_newest_picked(
        self,
        session: AsyncSession,
        *,
        window: RecordWindow,
        keys: Sequence[str],
        limit: int,
    ) -> list[PickedRow]:
        """与 `scan_newest` 同口径反扫，但三列 JSON 只搬点名的那几个键。

        ★ 序列只要几列，整行搬回来是把一整天的全部列跨网送一遍——几千行就够
        撞上语句超时。键的在场与否原样保留：公式列「算出空也算数」靠的就是它。
        Args: session, window, keys, limit。
        """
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
        """按时间窗正扫，取最早的 `limit + 1` 行。

        重算与批量撤销要从最早的一行往后推，故与 `scan_newest` 反向。
        Args: session, window, limit。
        """
        return await _scan_paged(
            session, window=window, wanted=limit + 1, is_newest_first=False
        )

    async def has_rows_in(
        self, session: AsyncSession, window: RecordWindow
    ) -> bool:
        """检查范围内有无待算行。Args: session, window。"""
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
        """这一刻之后还有没有别的行。

        ⚠ 判「下游过期」用的就是它：改一行历史会让它之后那些行的 `PREV` /
        时间窗结果失真（§5.10）。
        Args: session, table_id, ts, exclude_row_id。
        """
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
        """除了这一行，表里还有没有别的行。

        ⚠ 整表聚合（`*_ALL`）过期不能只看「之后」：改一行会改掉整列的
        min/max/sum，比它更早的行同样不准了。
        Args: session, table_id, row_id。
        """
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
        """窗口内最靠后的若干行，按 ts **降序**（`PREV` 要的就是这个序）。

        Args: session, window, limit。
        """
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
        """若干列在整表上的聚合底数，一次扫描算完全部列。

        Args: session, table_id, keys, exclude_row_id（编辑既有行时排除库里
            那份旧值——不排就是拿旧值和新值各算一遍）。
        """
        return await read_whole_stats(session, table_id, keys, exclude_row_id)

    async def upsert_collected(
        self,
        session: AsyncSession,
        *,
        table_id: uuid.UUID,
        rows: Sequence[CollectedRow],
        manual_keys: Sequence[str],
    ) -> None:
        """把一批采集行幂等写进去：撞上同一个桶就并进去，不新建第二行（D2）。

        ⚠ SET 子句里**没有** `overrides_json`、也没有 `source` / `created_by` /
        `created_at`：人工修正独占它自己那一列，采集与重算绝不覆盖（D4），而
        「谁写的、什么时候第一次写的」是这一行的出身，不该每拍改一次。
        ⚠ 更新时要把 `manual_keys` 从 EXCLUDED 里减掉：入参里带着人工录入列的
        默认值，那是给**新建**的行用的；不减就是每一拍都拿默认值盖掉人填的数。
        ⚠ `updated_at` 要显式推进：`onupdate` 是 ORM 层的钩子，核心层的 upsert
        走不到它，不写就永远停在第一次写入的时刻。
        Args: session, table_id, rows, manual_keys（非点位列的键）。
        """
        if not rows:
            return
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
        """删一行。

        ⚠ 走 DELETE 语句而不是 `session.delete`：主键含分区列 `ts`，条件里
        必须带上它才命中 chunk。
        Args: session, record。
        """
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
    """一列 JSONB 里只留下 `keys` 点名的键；一个都不在时为 NULL。

    ⚠ 可空的 JSONB 列里存着 JSON 的 `null`（不是 SQL NULL），`jsonb_each` 碰上
    非对象当场报错，故只展开对象。
    Args: column, keys（`text[]`）。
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
    """按键集分页取够 `wanted` 行，每条语句至多 `SCAN_PAGE_ROWS` 行。

    ⚠ 翻页锚点要 `(ts, row_id)` 两个键：同一个 ts 上可以有多行，只锚 ts 会在
    页缝上重复或漏掉其中一行。
    Args: session, window, wanted, is_newest_first（倒序还是正序）。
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
    """一行采集行的插入值。

    ⚠ 不带 `computed_json`：公式列在写完之后统一重算，插入时给它一个空值等于
    先把上一拍算出来的结果抹掉再算一遍。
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
    """推进一个删表批窗口；触及最大日历上界时返回 None。Args: start。"""
    try:
        return start + DELETE_BATCH_WINDOW
    except OverflowError:
        return None


def _is_postgresql(session: AsyncSession) -> bool:
    """当前会话是否连接 PostgreSQL。Args: session。"""
    bind = session.sync_session.bind
    return bind is not None and bind.dialect.name == "postgresql"


record_crud = RecordCrud()
