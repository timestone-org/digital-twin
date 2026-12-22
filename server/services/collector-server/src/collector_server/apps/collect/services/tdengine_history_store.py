"""提供基于 TDengine 超级表与 STMT2 批写的点位历史持久化存储。"""

from __future__ import annotations

import asyncio
import math
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol
from uuid import UUID

from lib.db import (
    TDENGINE_CAPABILITIES,
    TdengineColumnParam,
    TdengineError,
    TdengineStmt2Batch,
    TdengineTagParam,
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
    quote_tdengine_str,
)
from timeseries import (
    QUALITIES,
    TDENGINE_POINT_HISTORY_STABLE,
    TDENGINE_VALUE_TEXT_MAX_BYTES,
    point_subtable_name,
)

_VALID_QUALITIES = frozenset(QUALITIES)  # 合法质量位集合
_POINT_CODE_MAX_CHARS = 512  # 点位编码最大字符长度
_L1_TABLE_CHUNK_SIZE = 500  # L1 末值快路径单次查询子表上限
_L2_TABLE_CHUNK_SIZE = 200  # L2 超级表区间查询单次子表上限
_L2_TS_IN_CHUNK_SIZE = 200  # L2 单子表精确查询单次时间戳上限
_L2_NARROW_SPAN_US = 6 * 3600 * 1_000_000  # L2 超级表区间下推时间跨度上限
_MAX_QUERY_CONCURRENCY = 4  # L1 与 L2 分片并发查询上限
_MAX_WATERMARK_CACHE = 100_000  # 进程内子表高水位缓存上限


class TdengineHistoryClient(Protocol):
    """定义点位历史写入存储依赖的异步 TDengine 客户端最小接口。"""

    async def query(
        self, sql: str, *, timeout_s: float | None = None
    ) -> list[dict[str, object]]:
        """异步执行只读查询并返回按列名映射的行列表。

        Args: sql, timeout_s。
        """
        ...

    async def stmt2_insert(
        self,
        sql: str,
        batches: Sequence[TdengineStmt2Batch],
        *,
        timeout_s: float | None = None,
    ) -> int:
        """异步通过 STMT2 协议批量写入多张子表数据并返回影响行数。

        Args: sql, batches, timeout_s。
        """
        ...


@dataclass(frozen=True, slots=True)
class _PreparedRow:
    """表示已通过字段校验的单条待写点位历史记录。"""

    ts_us: int
    value_num: float | None
    value_text: str | None
    quality: str


def _empty_rows() -> dict[int, _PreparedRow]:
    """返回空的按微秒时间戳索引的待写行字典。"""
    return {}


@dataclass(slots=True)
class _SubtableGroup:
    """聚合同一目标子表的标签元数据、批内去重行及时间范围。"""

    table_name: str
    tags: tuple[TdengineTagParam, ...]
    rows_by_ts: dict[int, _PreparedRow] = field(default_factory=_empty_rows)
    min_ts_us: int = 0
    max_ts_us: int = 0
    is_ordered: bool = True


def _validate_value_num(raw: object) -> float | None:
    """校验数值列取值类型并确保其为有限浮点数。Args: raw。"""
    if raw is None:
        return None
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        raise ValueError("value_num 必须为数值或空值")
    numeric = float(raw)
    if not math.isfinite(numeric):
        raise ValueError("value_num 必须为有限数值")
    return numeric


def _validate_value_text(raw: object) -> str | None:
    """校验文本列取值类型、空字节禁令与 UTF-8 字节上限。Args: raw。"""
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ValueError("value_text 必须为字符串或空值")
    if "\x00" in raw:
        raise ValueError("value_text 不允许包含空字节")
    if len(raw.encode("utf-8")) > TDENGINE_VALUE_TEXT_MAX_BYTES:
        raise ValueError("value_text 超过 TDengine 字节上限")
    return raw


def _validate_row(row: Mapping[str, Any]) -> tuple[UUID, str, _PreparedRow]:
    """校验单条归档行字段并转换为微秒时间戳待写载体。Args: row。"""
    source_id = row.get("source_id")
    if not isinstance(source_id, UUID):
        raise ValueError("source_id 必须为 UUID")
    point_code = row.get("point_code")
    if (
        not isinstance(point_code, str)
        or not point_code
        or "\x00" in point_code
        or len(point_code) > _POINT_CODE_MAX_CHARS
    ):
        raise ValueError("point_code 必须为长度合规的非空字符串")
    ts = row.get("ts")
    if not isinstance(ts, datetime):
        raise ValueError("ts 必须为 datetime")
    quality = row.get("quality")
    if not isinstance(quality, str) or quality not in _VALID_QUALITIES:
        raise ValueError(f"非法的质量位：{quality!r}")
    value_num = _validate_value_num(row.get("value_num"))
    value_text = _validate_value_text(row.get("value_text"))
    return (
        source_id,
        point_code,
        _PreparedRow(
            ts_us=datetime_to_us(ts),
            value_num=value_num,
            value_text=value_text,
            quality=quality,
        ),
    )


def _record_keep_first(group: _SubtableGroup, row: _PreparedRow) -> None:
    """按到达顺序在子表分组内执行批内 Keep-First 去重。Args: group, row。"""
    ts_us = row.ts_us
    if not group.rows_by_ts:
        group.rows_by_ts[ts_us] = row
        group.min_ts_us = ts_us
        group.max_ts_us = ts_us
        return
    if ts_us in group.rows_by_ts:
        return
    group.rows_by_ts[ts_us] = row
    if ts_us > group.max_ts_us:
        group.max_ts_us = ts_us
    else:
        group.is_ordered = False
        group.min_ts_us = min(group.min_ts_us, ts_us)


def _resolve_subtable_meta(
    source_id: UUID,
    point_code: str,
    meta_cache: dict[
        tuple[UUID, str], tuple[str, tuple[TdengineTagParam, ...]]
    ],
    max_cache_size: int,
) -> tuple[str, tuple[TdengineTagParam, ...]]:
    """计算或复用测点对应的确定性子表名与 STMT2 标签载体。

    Args: source_id, point_code, meta_cache, max_cache_size。
    """
    pair = (source_id, point_code)
    cached = meta_cache.get(pair)
    if cached is not None:
        return cached
    meta = (
        point_subtable_name(source_id, point_code),
        (
            TdengineTagParam("varchar", str(source_id)),
            TdengineTagParam("nchar", point_code),
        ),
    )
    if max_cache_size > 0:
        while len(meta_cache) >= max_cache_size:
            del meta_cache[next(iter(meta_cache))]
        meta_cache[pair] = meta
    return meta


def _group_rows(
    rows: Sequence[Mapping[str, Any]],
    meta_cache: dict[
        tuple[UUID, str], tuple[str, tuple[TdengineTagParam, ...]]
    ],
    max_cache_size: int,
) -> dict[str, _SubtableGroup]:
    """校验全部输入行、按目标子表分组并完成批内去重。

    Args: rows, meta_cache, max_cache_size。
    """
    groups: dict[str, _SubtableGroup] = {}
    pair_cache: dict[tuple[UUID, str], _SubtableGroup] = {}
    for row in rows:
        source_id, point_code, prepared = _validate_row(row)
        pair = (source_id, point_code)
        group = pair_cache.get(pair)
        if group is None:
            table_name, tags = _resolve_subtable_meta(
                source_id, point_code, meta_cache, max_cache_size
            )
            group = _SubtableGroup(table_name=table_name, tags=tags)
            pair_cache[pair] = group
            groups[table_name] = group
        _record_keep_first(group, prepared)
    return groups


def _chunked[ItemT](items: Sequence[ItemT], size: int) -> list[Sequence[ItemT]]:
    """按固定步长切分输入序列。Args: items, size。"""
    return [items[start : start + size] for start in range(0, len(items), size)]


def _parse_ts_us(raw: object) -> int:
    """将驱动返回的时间戳值统一解析为 UTC 微秒整数。Args: raw。"""
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw
    return datetime_to_us(parse_tdengine_timestamp(raw))


async def _gather_bounded[ItemT, ResultT](
    items: Sequence[ItemT],
    worker: Callable[[ItemT], Awaitable[ResultT]],
    *,
    limit: int,
) -> list[ResultT]:
    """在并发上限控制下执行异步批次并在全员收敛后传播首个异常。

    Args: items, worker, limit。
    """
    if not items:
        return []
    if len(items) == 1:
        return [await worker(items[0])]
    semaphore = asyncio.Semaphore(limit)

    async def run_one(item: ItemT) -> ResultT:
        """在并发信号量保护下执行单个分片任务。Args: item。"""
        async with semaphore:
            return await worker(item)

    outcomes = await asyncio.gather(
        *(run_one(item) for item in items),
        return_exceptions=True,
    )
    results: list[ResultT] = []
    for outcome in outcomes:
        if isinstance(outcome, BaseException):
            raise outcome
        results.append(outcome)
    return results


def _candidate_max_ts_us(group: _SubtableGroup, last_ts_us: int) -> int:
    """计算单张碰撞子表待判重时间戳集合的精确上界。

    Args: group, last_ts_us。
    """
    if group.max_ts_us <= last_ts_us:
        return group.max_ts_us
    return max(ts_us for ts_us in group.rows_by_ts if ts_us <= last_ts_us)


def _pack_narrow_chunks(
    colliding: Sequence[tuple[_SubtableGroup, int]],
) -> tuple[
    list[tuple[list[_SubtableGroup], int, int]],
    list[tuple[_SubtableGroup, int]],
]:
    """将碰撞子表划分为窄时间窗超级表分片与宽跨度单表查询目标。

    Args: colliding。
    """
    narrow_entries: list[tuple[int, int, _SubtableGroup]] = []
    wide_targets: list[tuple[_SubtableGroup, int]] = []
    for group, last_ts_us in colliding:
        cand_min = group.min_ts_us
        cand_max = _candidate_max_ts_us(group, last_ts_us)
        if cand_max - cand_min > _L2_NARROW_SPAN_US:
            wide_targets.append((group, last_ts_us))
        else:
            narrow_entries.append((cand_min, cand_max, group))
    narrow_entries.sort(key=lambda item: (item[0], item[1]))
    narrow_chunks: list[tuple[list[_SubtableGroup], int, int]] = []
    current_groups: list[_SubtableGroup] = []
    chunk_min = 0
    chunk_max = 0
    for cand_min, cand_max, group in narrow_entries:
        if not current_groups:
            current_groups = [group]
            chunk_min = cand_min
            chunk_max = cand_max
            continue
        next_max = max(chunk_max, cand_max)
        if (
            len(current_groups) < _L2_TABLE_CHUNK_SIZE
            and next_max - chunk_min <= _L2_NARROW_SPAN_US
        ):
            current_groups.append(group)
            chunk_max = next_max
        else:
            narrow_chunks.append((current_groups, chunk_min, chunk_max))
            current_groups = [group]
            chunk_min = cand_min
            chunk_max = cand_max
    if current_groups:
        narrow_chunks.append((current_groups, chunk_min, chunk_max))
    return narrow_chunks, wide_targets


def _make_stmt2_batch(
    table_name: str,
    tags: tuple[TdengineTagParam, ...],
    rows: Sequence[_PreparedRow],
) -> TdengineStmt2Batch:
    """将单张子表的有序待写行封装为 STMT2 参数载体。

    Args: table_name, tags, rows。
    """
    if len(rows) == 1:
        only = rows[0]
        return TdengineStmt2Batch(
            table_name=table_name,
            tags=tags,
            columns=(
                TdengineColumnParam("timestamp_us", [only.ts_us]),
                TdengineColumnParam("double", [only.value_num]),
                TdengineColumnParam("varchar", [only.value_text]),
                TdengineColumnParam("varchar", [only.quality]),
            ),
        )
    return TdengineStmt2Batch(
        table_name=table_name,
        tags=tags,
        columns=(
            TdengineColumnParam("timestamp_us", [row.ts_us for row in rows]),
            TdengineColumnParam("double", [row.value_num for row in rows]),
            TdengineColumnParam("varchar", [row.value_text for row in rows]),
            TdengineColumnParam("varchar", [row.quality for row in rows]),
        ),
    )


@dataclass(frozen=True, slots=True)
class _Stmt2Chunk:
    """封装单次 STMT2 提交批次及对应各子表的最大时间戳。"""

    batches: list[TdengineStmt2Batch]
    max_ts_by_table: tuple[tuple[str, int], ...]


def _build_stmt2_chunks(
    groups: Sequence[_SubtableGroup], batch_rows: int
) -> list[_Stmt2Chunk]:
    """将各子表剩余行按时间戳升序切分为不超过总行上限的 STMT2 提交批次。

    Args: groups, batch_rows。
    """
    chunks: list[_Stmt2Chunk] = []
    current_batches: list[TdengineStmt2Batch] = []
    current_watermarks: list[tuple[str, int]] = []
    remaining = batch_rows
    for group in groups:
        if not group.rows_by_ts:
            continue
        values = group.rows_by_ts.values()
        ordered = (
            list(values)
            if group.is_ordered
            else sorted(values, key=lambda row: row.ts_us)
        )
        offset = 0
        total = len(ordered)
        while offset < total:
            take = min(remaining, total - offset)
            slice_rows = ordered[offset : offset + take]
            current_batches.append(
                _make_stmt2_batch(group.table_name, group.tags, slice_rows)
            )
            current_watermarks.append((group.table_name, slice_rows[-1].ts_us))
            offset += take
            remaining -= take
            if remaining == 0:
                chunks.append(
                    _Stmt2Chunk(
                        batches=current_batches,
                        max_ts_by_table=tuple(current_watermarks),
                    )
                )
                current_batches = []
                current_watermarks = []
                remaining = batch_rows
    if current_batches:
        chunks.append(
            _Stmt2Chunk(
                batches=current_batches,
                max_ts_by_table=tuple(current_watermarks),
            )
        )
    return chunks


class TdenginePointHistoryStore:
    """提供支持 Keep-First 幂等与 STMT2 批写的 TDengine 点位历史写入器。"""

    def __init__(
        self,
        *,
        client: TdengineHistoryClient,
        batch_rows: int,
        stable_name: str = TDENGINE_POINT_HISTORY_STABLE,
        max_watermark_cache: int = _MAX_WATERMARK_CACHE,
    ) -> None:
        """初始化 TDengine 点位历史写入存储、批大小上限与水位缓存容量。

        Args: client, batch_rows, stable_name, max_watermark_cache。
        """
        self._client = client
        self._batch_rows = min(
            max(batch_rows, 1), TDENGINE_CAPABILITIES.max_batch_rows
        )
        self._max_watermark_cache = max(max_watermark_cache, 0)
        self._known_last_ts: dict[str, int] = {}
        self._meta_cache: dict[
            tuple[UUID, str], tuple[str, tuple[TdengineTagParam, ...]]
        ] = {}
        self._stable_sql = quote_tdengine_ident(stable_name)
        self._insert_sql = (
            f"INSERT INTO ? USING {self._stable_sql} "  # noqa: S608
            "TAGS (?, ?) VALUES (?, ?, ?, ?)"
        )

    @property
    def batch_rows(self) -> int:
        """返回单次 STMT2 提交允许的最大总行数。"""
        return self._batch_rows

    async def store(self, rows: Sequence[Mapping[str, Any]]) -> int:
        """批量校验、幂等去重并落库点位历史记录，返回实际新增行数。

        Args: rows。
        """
        if not rows:
            return 0
        groups = _group_rows(rows, self._meta_cache, self._max_watermark_cache)
        colliding = await self._find_colliding(groups)
        if colliding:
            await self._prune_existing(groups, colliding)
        chunks = _build_stmt2_chunks(tuple(groups.values()), self._batch_rows)
        if not chunks:
            return 0
        inserted = 0
        for chunk in chunks:
            inserted += await self._client.stmt2_insert(
                self._insert_sql, chunk.batches
            )
            for table_name, max_ts_us in chunk.max_ts_by_table:
                self._record_watermark(table_name, max_ts_us)
        return inserted

    def _record_watermark(self, table_name: str, last_ts_us: int) -> None:
        """按单调递增语义记录子表高水位并按最早插入顺序维持缓存上限。

        Args: table_name, last_ts_us。
        """
        if self._max_watermark_cache <= 0:
            return
        existing = self._known_last_ts.get(table_name)
        if existing is not None:
            if last_ts_us > existing:
                self._known_last_ts[table_name] = last_ts_us
            return
        while len(self._known_last_ts) >= self._max_watermark_cache:
            del self._known_last_ts[next(iter(self._known_last_ts))]
        self._known_last_ts[table_name] = last_ts_us

    async def _find_colliding(
        self, groups: Mapping[str, _SubtableGroup]
    ) -> list[tuple[_SubtableGroup, int]]:
        """结合进程内高水位缓存与 L1 查询筛出需要 L2 判重的碰撞子表。

        Args: groups。
        """
        unknown_tables: list[str] = []
        colliding: list[tuple[_SubtableGroup, int]] = []
        for table_name, group in groups.items():
            cached_ts = self._known_last_ts.get(table_name)
            if cached_ts is None:
                unknown_tables.append(table_name)
            elif group.min_ts_us <= cached_ts:
                colliding.append((group, cached_ts))
        if unknown_tables:
            fetched = await self._fetch_last_timestamps(unknown_tables)
            for table_name, last_ts in fetched.items():
                self._record_watermark(table_name, last_ts)
                group = groups[table_name]
                if group.min_ts_us <= last_ts:
                    colliding.append((group, last_ts))
        return colliding

    async def _fetch_last_timestamps(
        self, table_names: Sequence[str]
    ) -> dict[str, int]:
        """分片并发查询目标子表最新时间戳以跳过单调新写判重。

        Args: table_names。
        """
        chunks = _chunked(table_names, _L1_TABLE_CHUNK_SIZE)

        async def query_chunk(
            chunk: Sequence[str],
        ) -> list[dict[str, object]]:
            """查询单个子表分片的最新时间戳。Args: chunk。"""
            in_clause = ", ".join(quote_tdengine_str(name) for name in chunk)
            sql = (
                f"SELECT tbname, LAST(ts) AS last_ts "  # noqa: S608
                f"FROM {self._stable_sql} "
                f"WHERE tbname IN ({in_clause}) PARTITION BY tbname"
            )
            return await self._client.query(sql)

        batches = await _gather_bounded(
            chunks, query_chunk, limit=_MAX_QUERY_CONCURRENCY
        )
        last_ts_by_table: dict[str, int] = {}
        for result_rows in batches:
            for row in result_rows:
                table_name = row.get("tbname")
                raw_last_ts = row.get("last_ts")
                if isinstance(table_name, str) and raw_last_ts is not None:
                    last_ts_by_table[table_name] = _parse_ts_us(raw_last_ts)
        return last_ts_by_table

    async def _prune_existing(
        self,
        groups: Mapping[str, _SubtableGroup],
        colliding: Sequence[tuple[_SubtableGroup, int]],
    ) -> None:
        """对时间重叠的子表执行 L2 精确判重并移除已落库时间戳。

        Args: groups, colliding。
        """
        narrow_chunks, wide_targets = _pack_narrow_chunks(colliding)
        if narrow_chunks:
            await self._prune_narrow_chunks(groups, narrow_chunks)
        if wide_targets:
            await self._prune_wide_targets(wide_targets)

    async def _prune_narrow_chunks(
        self,
        groups: Mapping[str, _SubtableGroup],
        narrow_chunks: Sequence[tuple[list[_SubtableGroup], int, int]],
    ) -> None:
        """通过超级表窄时间窗分片查询并发剔除已存在记录。

        Args: groups, narrow_chunks。
        """

        async def query_chunk(
            chunk: tuple[list[_SubtableGroup], int, int],
        ) -> list[dict[str, object]]:
            """执行单个窄时间窗分片的超级表时间戳查询。Args: chunk。"""
            chunk_groups, min_ts_us, max_ts_us = chunk
            in_clause = ", ".join(
                quote_tdengine_str(group.table_name) for group in chunk_groups
            )
            sql = (
                f"SELECT tbname, ts FROM {self._stable_sql} "  # noqa: S608
                f"WHERE tbname IN ({in_clause}) "
                f"AND ts >= {min_ts_us} AND ts <= {max_ts_us}"
            )
            return await self._client.query(sql)

        batches = await _gather_bounded(
            narrow_chunks, query_chunk, limit=_MAX_QUERY_CONCURRENCY
        )
        for result_rows in batches:
            for row in result_rows:
                table_name = row.get("tbname")
                raw_ts = row.get("ts")
                if isinstance(table_name, str) and raw_ts is not None:
                    group = groups.get(table_name)
                    if group is not None:
                        group.rows_by_ts.pop(_parse_ts_us(raw_ts), None)

    async def _prune_wide_targets(
        self, wide_targets: Sequence[tuple[_SubtableGroup, int]]
    ) -> None:
        """对跨度超限的子表按时间戳精确列表查询并发剔除已存在记录。

        Args: wide_targets。
        """
        tasks: list[tuple[_SubtableGroup, Sequence[int]]] = []
        for group, last_ts_us in wide_targets:
            candidate_ts = [
                ts_us for ts_us in group.rows_by_ts if ts_us <= last_ts_us
            ]
            tasks.extend(
                (group, ts_chunk)
                for ts_chunk in _chunked(candidate_ts, _L2_TS_IN_CHUNK_SIZE)
            )

        async def query_one(
            task: tuple[_SubtableGroup, Sequence[int]],
        ) -> tuple[_SubtableGroup, list[dict[str, object]]]:
            """查询单张子表指定时间戳切片的已有记录。Args: task。"""
            group, ts_chunk = task
            quoted_table = quote_tdengine_ident(group.table_name)
            in_clause = ", ".join(str(ts_us) for ts_us in ts_chunk)
            sql = (
                f"SELECT ts FROM {quoted_table} "  # noqa: S608
                f"WHERE ts IN ({in_clause})"
            )
            try:
                rows = await self._client.query(sql)
            except TdengineError as error:
                if error.is_table_not_found:
                    return group, []
                raise
            return group, rows

        results = await _gather_bounded(
            tasks, query_one, limit=_MAX_QUERY_CONCURRENCY
        )
        for group, result_rows in results:
            for row in result_rows:
                raw_ts = row.get("ts")
                if raw_ts is not None:
                    group.rows_by_ts.pop(_parse_ts_us(raw_ts), None)


__all__ = ["TdengineHistoryClient", "TdenginePointHistoryStore"]
