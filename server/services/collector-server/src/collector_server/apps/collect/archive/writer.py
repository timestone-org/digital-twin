"""归档写入模块：从归档流读取批次并写入历史归档表。

数据流见 docs/COLLECT_DESIGN.md §4.3 的 ⑦。
"""

import asyncio
import contextlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol
from uuid import UUID

from sqlalchemy.exc import DataError, DBAPIError, StatementError

from collector_server.apps.collect import tuning
from collector_server.apps.collect.tuning import PlanView
from collector_server.stream import ArchiveStream, StreamEntry, source_of
from lib.db import TdengineError
from lib.logging import get_logger
from timeseries import normalize_quality, split_value

_logger = get_logger("collect.archive.writer")

MS_PER_S = 1000  # 秒转毫秒系数
ENTRIES_PER_READ = 64  # 单次读取流条目上限
MAX_ROUNDS_PER_FLUSH = 50  # 单流单轮最大排空轮次
MIN_FLUSH_INTERVAL_MS = 100  # 最小刷写周期毫秒数
_DATA_ERROR_TYPES = (  # 不可恢复的数据异常类型
    DataError,
    UnicodeError,
    ValueError,
    TypeError,
    OverflowError,
)


def _is_unrecoverable_row_error(error: BaseException) -> bool:
    """判断异常是否属于不可恢复的单行数据或编码错误。

    Args: error。
    """
    if isinstance(error, TdengineError):
        return error.is_data_error
    if isinstance(error, DBAPIError) and error.connection_invalidated:
        return False
    if isinstance(error, _DATA_ERROR_TYPES):
        return True
    if isinstance(error, StatementError) and error.orig is not None:
        if isinstance(error.orig, _DATA_ERROR_TYPES):
            return True
        state = getattr(error.orig, "sqlstate", None)
        if isinstance(state, str) and state.startswith("22"):
            return True
    return False


class HistoryStore(Protocol):
    """历史归档写入接口协议。"""

    async def store(self, rows: Sequence[Mapping[str, Any]]) -> int:
        """批量写入历史归档行并返回实际写入行数。

        Args: rows。
        """
        ...


@dataclass(frozen=True)
class WriterOptions:
    """归档写入器刷写周期配置。"""

    flush_interval_ms: int


def to_row(
    source_id: UUID, payload: Mapping[str, Any]
) -> dict[str, Any] | None:
    """将归档流条目载荷转换为历史表行字典，格式无效时返回空。

    Args: source_id, payload。
    """
    point_code = payload.get("point_code")
    ts = _as_ts(payload.get("ts_ms"))
    if not isinstance(point_code, str) or not point_code or ts is None:
        return None
    value_num, value_text = split_value(payload.get("value"))
    return {
        "source_id": source_id,
        "point_code": point_code,
        "ts": ts,
        "value_num": value_num,
        "value_text": value_text,
        "quality": normalize_quality(payload.get("quality")),
    }


def _as_ts(value: object) -> datetime | None:
    """将毫秒时间戳转换为 UTC 时间对象，无效或越界时返回空。

    Args: value。
    """
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    try:
        return datetime.fromtimestamp(value / MS_PER_S, tz=UTC)
    except (OSError, OverflowError, ValueError):
        return None


class Leadership(Protocol):
    """副本主备身份与关停让出状态协议。"""

    @property
    def is_leader(self) -> bool:
        """返回本副本当前是否持有主副本租约。"""
        ...

    @property
    def has_released_for_shutdown(self) -> bool:
        """返回本副本是否已因正常关停而释放主副本租约。"""
        ...


class ArchiveWriter:
    """持续消费归档流并写入历史归档存储。"""

    def __init__(
        self,
        *,
        stream: ArchiveStream,
        store: HistoryStore,
        options: WriterOptions,
        plan: PlanView | None = None,
    ) -> None:
        """初始化归档写入器。

        Args: stream, store, options, plan。
        """
        self._stream = stream
        self._store = store
        self._flush_interval_ms = options.flush_interval_ms
        self._plan = plan
        self._leadership: Leadership | None = None
        self._stopped = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._written = 0
        self._dropped = 0

    @property
    def written(self) -> int:
        """返回累计写入归档存储的行数。"""
        return self._written

    @property
    def dropped(self) -> int:
        """返回因格式无效或不可恢复错误被丢弃的行数。"""
        return self._dropped

    def bind_leadership(self, leadership: Leadership) -> None:
        """绑定副本主备状态查询对象。

        Args: leadership。
        """
        self._leadership = leadership

    async def start(self) -> None:
        """启动归档落库后台循环。"""
        self._stopped.clear()
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        """停止落库循环并排空归档流中的剩余条目。"""
        self._stopped.set()
        task, self._task = self._task, None
        if task is not None:
            await task
        await self.flush_once(is_shutdown_drain=True)

    async def flush_once(self, *, is_shutdown_drain: bool = False) -> int:
        """排空当前各条归档流并返回本轮落库行数。

        Args: is_shutdown_drain。
        """
        if not self._can_drain(is_shutdown_drain=is_shutdown_drain):
            return 0
        try:
            keys = await self._stream.keys()
        except Exception as error:
            _logger.error(
                "archive_keys_failed",
                "列不出归档流，本轮跳过",
                error_type=type(error).__name__,
            )
            return 0
        total = 0
        for key in keys:
            if not self._can_drain(is_shutdown_drain=is_shutdown_drain):
                break
            total += await self._drain(key, is_shutdown_drain=is_shutdown_drain)
        return total

    def _can_drain(self, *, is_shutdown_drain: bool = False) -> bool:
        """判断当前副本是否允许消费归档流。

        Args: is_shutdown_drain。
        """
        leadership = self._leadership
        if leadership is None:
            return True
        if leadership.is_leader:
            return True
        return is_shutdown_drain and leadership.has_released_for_shutdown

    async def _drain(self, key: str, *, is_shutdown_drain: bool = False) -> int:
        """排空指定归档流直至清空或达到单轮预算。

        Args: key, is_shutdown_drain。
        """
        source_id = source_of(key)
        if source_id is None:
            return 0
        total = 0
        for _ in range(MAX_ROUNDS_PER_FLUSH):
            if not self._can_drain(is_shutdown_drain=is_shutdown_drain):
                return total
            written, should_continue = await self._drain_once(key, source_id)
            total += written
            if not should_continue:
                return total
        _logger.warning(
            "archive_drain_budget_spent",
            "归档流一轮没排干，下一拍继续",
            source_id=str(source_id),
            written=total,
        )
        return total

    async def _drain_once(self, key: str, source_id: UUID) -> tuple[int, bool]:
        """读取一批归档条目、完成写库后确认删除。

        Args: key, source_id。
        """
        written = 0
        try:
            entries = await self._stream.read(key, count=ENTRIES_PER_READ)
            if not entries:
                return written, False
            rows = self._decode(source_id, entries)
            if rows:
                written = await self._store_rows(source_id, rows)
            await self._stream.delete(
                key, [entry.entry_id for entry in entries]
            )
        except Exception as error:
            _logger.error(
                "archive_write_failed",
                "归档落库失败，条目留在流里下一轮重试",
                source_id=str(source_id),
                error_type=type(error).__name__,
            )
            return written, False
        return written, True

    async def _store_rows(
        self, source_id: UUID, rows: Sequence[Mapping[str, Any]]
    ) -> int:
        """批量写入归档行，遇不可恢复错误时隔离丢弃问题行。

        Args: source_id, rows。
        """
        try:
            written = await self._store.store(rows)
        except Exception as error:
            if not _is_unrecoverable_row_error(error):
                raise
            if len(rows) == 1:
                self._report_poison(source_id, 1, type(error).__name__)
                return 0
            return await self._store_isolated(source_id, rows)
        self._written += written
        return written

    async def _store_isolated(
        self, source_id: UUID, rows: Sequence[Mapping[str, Any]]
    ) -> int:
        """逐行写入以保留有效数据并丢弃不可恢复问题行。

        Args: source_id, rows。
        """
        written = 0
        poisoned = 0
        last_error_type = ""
        for row in rows:
            try:
                count = await self._store.store([row])
            except Exception as error:
                if not _is_unrecoverable_row_error(error):
                    raise
                poisoned += 1
                last_error_type = type(error).__name__
                continue
            written += count
            self._written += count
        if poisoned:
            self._report_poison(source_id, poisoned, last_error_type)
        return written

    def _report_poison(
        self, source_id: UUID, dropped: int, error_type: str
    ) -> None:
        """累加并记录被隔离丢弃的问题行数。

        Args: source_id, dropped, error_type。
        """
        self._dropped += dropped
        _logger.error(
            "archive_poison_row_dropped",
            "归档行因不可恢复的数据或编码错误被隔离丢弃，其余有效行已落库",
            source_id=str(source_id),
            dropped=dropped,
            dropped_total=self._dropped,
            error_type=error_type,
        )

    def _decode(
        self, source_id: UUID, entries: Sequence[StreamEntry]
    ) -> list[dict[str, Any]]:
        """将流条目解包为归档表行并丢弃无效条目。

        Args: source_id, entries。
        """
        rows: list[dict[str, Any]] = []
        broken = 0
        for entry in entries:
            for payload in entry.rows:
                row = to_row(source_id, payload)
                if row is None:
                    broken += 1
                    continue
                rows.append(row)
        if broken:
            self._report_broken(source_id, broken)
        return rows

    def _report_broken(self, source_id: UUID, broken: int) -> None:
        """累加并记录因格式无效丢弃的归档行数。

        Args: source_id, broken。
        """
        self._dropped += broken
        _logger.error(
            "archive_row_undecodable",
            "归档行形状不对，已丢弃",
            source_id=str(source_id),
            dropped=broken,
            dropped_total=self._dropped,
        )

    def _interval_s_now(self) -> float:
        """返回当前生效的落库周期秒数。"""
        override = tuning.int_param(
            None if self._plan is None else self._plan.current,
            tuning.SECTION_ARCHIVE,
            tuning.KEY_WRITER_FLUSH_MS,
        )
        interval_ms = (
            override if override is not None else self._flush_interval_ms
        )
        return max(interval_ms, MIN_FLUSH_INTERVAL_MS) / 1000

    async def _loop(self) -> None:
        """按配置周期持续排空归档流直至收到停止信号。"""
        while not self._stopped.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(
                    self._stopped.wait(), timeout=self._interval_s_now()
                )
            await self.flush_once()
