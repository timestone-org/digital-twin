"""归档缓冲模块：负责订阅心跳补发、待归档读数暂存与定期写入归档流。

数据流见 docs/COLLECT_DESIGN.md §4.3 的 ③⑥。
"""

import asyncio
import contextlib
from collections import deque
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from collector_server.apps.collect import tuning
from collector_server.apps.collect.archive.admission import (
    DEFAULT_POLICY,
    DISABLED_POLICY,
    AdmissionGate,
    ArchivePolicy,
    PointKey,
    policies_of,
)
from collector_server.apps.collect.drivers.base import ValueSink
from collector_server.apps.collect.tuning import PlanView
from collector_server.clock import Clock, utc_now_ms
from collector_server.stream import ArchiveStream
from lib.logging import get_logger
from timeseries import Quality

_logger = get_logger("collect.archive.buffer")

MIN_FLUSH_INTERVAL_MS = 50  # 最小刷写间隔毫秒数
HEARTBEAT_SWEEP_INTERVAL_MS = 1_000  # 心跳扫描周期毫秒数


class SourceLiveness(Protocol):
    """数据源在线状态与订阅模式查询协议。"""

    def is_online(self, source_id: UUID) -> bool:
        """判断指定数据源当前是否在线。

        Args: source_id。
        """
        ...

    def is_subscribing(self, source_id: UUID) -> bool:
        """判断指定数据源当前是否处于订阅模式。

        Args: source_id。
        """
        ...


@dataclass(frozen=True)
class ArchiveRow:
    """单条待归档历史读数记录。"""

    point_code: str
    value: object
    ts_ms: int
    quality: Quality

    def to_payload(self) -> dict[str, object]:
        """将记录序列化为归档流条目载荷。"""
        return {
            "point_code": self.point_code,
            "value": self.value,
            "ts_ms": self.ts_ms,
            "quality": self.quality,
        }


@dataclass(frozen=True)
class ArchiveOptions:
    """归档缓冲容量、批大小与刷写节奏配置。"""

    flush_interval_ms: int
    max_rows: int
    batch_rows: int
    stream_maxlen: int
    is_enabled: bool = True


class ArchiveBuffer:
    """管理全部数据源的归档缓冲并定期写入归档流。"""

    def __init__(
        self,
        *,
        stream: ArchiveStream,
        plan: PlanView,
        options: ArchiveOptions,
        clock: Clock = utc_now_ms,
    ) -> None:
        """初始化归档缓冲及其配置。

        Args: stream, plan, options, clock。
        """
        self._stream = stream
        self._plan = plan
        self._options = options
        self._clock = clock
        self._interval_s = (
            max(options.flush_interval_ms, MIN_FLUSH_INTERVAL_MS) / 1000
        )
        self._rows: deque[tuple[UUID, ArchiveRow]] = deque(
            maxlen=options.max_rows
        )
        self._gate = AdmissionGate(clock=clock)
        self._policies: dict[PointKey, ArchivePolicy] = {}
        self._plan_version: str | None = None
        self._liveness: SourceLiveness | None = None
        self._swept_at_ms = 0
        self._heartbeats = 0
        self._stopped = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._dropped = 0
        self._overflowed = 0
        self._reported_overflows = 0

    @property
    def dropped(self) -> int:
        """返回累计丢弃的归档行数。"""
        return self._dropped

    @property
    def overflowed(self) -> int:
        """返回因缓冲容量满而丢弃的归档行数。"""
        return self._overflowed

    @property
    def pending(self) -> int:
        """返回当前缓冲中待写入的归档行数。"""
        return len(self._rows)

    @property
    def heartbeats(self) -> int:
        """返回累计补发的心跳归档行数。"""
        return self._heartbeats

    def bind_liveness(self, liveness: SourceLiveness) -> None:
        """绑定数据源在线状态与订阅模式查询对象。

        Args: liveness。
        """
        self._liveness = liveness

    def sink_for(self, source_id: UUID) -> ValueSink:
        """为指定数据源创建归档读数接收回调。

        Args: source_id。
        """

        def record(
            point_code: str, value: object, ts_ms: int, quality: Quality
        ) -> None:
            """转发指定数据源的单条采样读数至归档缓冲。

            Args: point_code, value, ts_ms, quality。
            """
            self.record(source_id, point_code, value, ts_ms, quality)

        return record

    def record(
        self,
        source_id: UUID,
        point_code: str,
        value: object,
        ts_ms: int,
        quality: Quality,
    ) -> None:
        """按准入规则接收并暂存单条采样读数。

        Args: source_id, point_code, value, ts_ms, quality。
        """
        self._refresh_policies()
        key = (source_id, point_code)
        policy = (
            self._policies.get(key, DEFAULT_POLICY)
            if self._enabled_now()
            else DISABLED_POLICY
        )
        state = self._liveness
        is_polling = (
            state is not None
            and state.is_online(source_id)
            and not state.is_subscribing(source_id)
        )
        sample = self._gate.admit(
            key, policy, (value, ts_ms, quality), is_polling=is_polling
        )
        if sample is not None:
            self._push(source_id, ArchiveRow(point_code, *sample))

    def invalidate_point(self, source_id: UUID, point_code: str) -> None:
        """清除指定点位的观测记录与归档准入基线。

        Args: source_id, point_code。
        """
        self._gate.invalidate((source_id, point_code))

    def _push(self, source_id: UUID, row: ArchiveRow) -> None:
        """将单条待归档记录写入缓冲并在满载时丢弃最旧记录。

        Args: source_id, row。
        """
        if len(self._rows) == self._rows.maxlen:
            self._dropped += 1
            self._overflowed += 1
        self._rows.append((source_id, row))

    async def start(self) -> None:
        """启动定期刷写任务。"""
        self._stopped.clear()
        self._refresh_policies()
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        """停止刷写任务并刷出缓冲中的剩余记录。"""
        self._stopped.set()
        task, self._task = self._task, None
        if task is not None:
            await task
        await self.flush_once()

    async def flush_once(self) -> None:
        """执行一次心跳补发并将当前窗口记录按数据源写入归档流。"""
        self._refresh_policies()
        self._heartbeat()
        pending = self._swap()
        for source_id, rows in _by_source(pending):
            await self._append(source_id, rows)
        self._report_overflow()

    def _heartbeat(self) -> None:
        """为在线订阅点位补发到期心跳并清理离线数据源观测记录。"""
        liveness = self._liveness
        if liveness is None:
            return
        now_ms = self._clock()
        if now_ms - self._swept_at_ms < HEARTBEAT_SWEEP_INTERVAL_MS:
            return
        self._swept_at_ms = now_ms
        is_enabled = self._enabled_now()
        states: dict[UUID, tuple[bool, bool]] = {}
        for key in self._gate.seen_keys():
            source_id = key[0]
            state = states.get(source_id)
            if state is None:
                state = states[source_id] = (
                    liveness.is_online(source_id),
                    liveness.is_subscribing(source_id),
                )
            is_online, is_subscribing = state
            if not is_online:
                self._gate.forget_seen(key)
            elif is_subscribing and is_enabled:
                self._heartbeat_one(key, now_ms)

    def _heartbeat_one(self, key: PointKey, now_ms: int) -> None:
        """尝试为单个点位生成并入队到期心跳记录。

        Args: key, now_ms。
        """
        policy = self._policies.get(key, DEFAULT_POLICY)
        sample = self._gate.heartbeat(key, policy, now_ms)
        if sample is None:
            return
        value, ts_ms, quality = sample
        self._heartbeats += 1
        self._push(
            key[0],
            ArchiveRow(
                point_code=key[1], value=value, ts_ms=ts_ms, quality=quality
            ),
        )

    def _swap(self) -> list[tuple[UUID, ArchiveRow]]:
        """取出当前窗口全部待写记录并重置缓冲容量。"""
        pending = list(self._rows)
        self._rows = deque(maxlen=self._max_rows_now())
        return pending

    def _enabled_now(self) -> bool:
        """返回当前生效的归档总开关状态。"""
        override = tuning.bool_param(
            self._plan.current,
            tuning.SECTION_ARCHIVE,
            tuning.KEY_ARCHIVE_ENABLED,
        )
        return override if override is not None else self._options.is_enabled

    def _max_rows_now(self) -> int:
        """返回当前生效的缓冲最大行数上限。"""
        override = tuning.int_param(
            self._plan.current,
            tuning.SECTION_ARCHIVE,
            tuning.KEY_BUFFER_MAX_ROWS,
        )
        return override if override is not None else self._options.max_rows

    def _batch_rows_now(self) -> int:
        """返回当前生效的单批写入行数。"""
        override = tuning.int_param(
            self._plan.current, tuning.SECTION_ARCHIVE, tuning.KEY_BATCH_ROWS
        )
        return override if override is not None else self._options.batch_rows

    def _stream_maxlen_now(self) -> int:
        """返回当前生效的归档流长度上限。"""
        override = tuning.int_param(
            self._plan.current,
            tuning.SECTION_ARCHIVE,
            tuning.KEY_STREAM_MAXLEN,
        )
        return override if override is not None else self._options.stream_maxlen

    async def _append(
        self, source_id: UUID, rows: Sequence[ArchiveRow]
    ) -> None:
        """将指定数据源的待归档记录分批追加至归档流。

        Args: source_id, rows。
        """
        stream_maxlen = self._stream_maxlen_now()
        batches = list(_batched(rows, self._batch_rows_now()))
        for index, batch in enumerate(batches):
            try:
                length = await self._stream.append(
                    source_id,
                    encode_rows(batch),
                    maxlen=stream_maxlen,
                )
            except Exception as error:
                lost = sum(len(item) for item in batches[index:])
                self._dropped += lost
                _logger.error(
                    "archive_append_failed",
                    "归档缓冲写不进 Redis，本数据源这一窗已丢弃",
                    source_id=str(source_id),
                    dropped=lost,
                    dropped_total=self._dropped,
                    error_type=type(error).__name__,
                )
                return
            self._warn_if_full(source_id, length, maxlen=stream_maxlen)

    def _warn_if_full(
        self, source_id: UUID, length: int, *, maxlen: int
    ) -> None:
        """当归档流达到容量上限时记录告警日志。

        Args: source_id, length, maxlen。
        """
        if length < maxlen:
            return
        _logger.error(
            "archive_stream_full",
            "归档流已达上限，最旧的条目正在被裁掉，检查落库是否卡住",
            source_id=str(source_id),
            stream_length=length,
            stream_maxlen=maxlen,
        )

    def _report_overflow(self) -> None:
        """当本窗口发生缓冲溢出丢弃时记录错误日志。"""
        if self._overflowed == self._reported_overflows:
            return
        _logger.error(
            "archive_buffer_overflow",
            "归档缓冲超出上限，最旧的行已被挤掉",
            dropped=self._overflowed - self._reported_overflows,
            dropped_total=self._dropped,
            buffer_max=self._max_rows_now(),
        )
        self._reported_overflows = self._overflowed

    def _refresh_policies(self) -> None:
        """在采集计划版本变化时刷新点位归档策略与保留集合。"""
        plan = self._plan.current
        if plan is None or plan.version == self._plan_version:
            return
        self._policies = policies_of(plan)
        self._plan_version = plan.version
        archive_keys = (
            frozenset(
                key
                for key, policy in self._policies.items()
                if policy.archive_enabled
            )
            if self._enabled_now()
            else frozenset[PointKey]()
        )
        self._gate.retain(frozenset(self._policies), archive_keys=archive_keys)

    async def _loop(self) -> None:
        """按配置周期持续执行刷写直至收到停止信号。"""
        while not self._stopped.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(
                    self._stopped.wait(), timeout=self._interval_s
                )
            await self.flush_once()


def _by_source(
    pending: Sequence[tuple[UUID, ArchiveRow]],
) -> list[tuple[UUID, list[ArchiveRow]]]:
    """按数据源对缓冲记录分组并保持组内原有顺序。

    Args: pending。
    """
    grouped: dict[UUID, list[ArchiveRow]] = {}
    for source_id, row in pending:
        grouped.setdefault(source_id, []).append(row)
    return list(grouped.items())


def _batched(
    rows: Sequence[ArchiveRow], size: int
) -> Iterator[Sequence[ArchiveRow]]:
    """按指定批大小切分待归档记录序列。

    Args: rows, size。
    """
    for start in range(0, len(rows), size):
        yield rows[start : start + size]


def encode_rows(rows: Sequence[ArchiveRow]) -> list[Mapping[str, object]]:
    """将一组归档记录序列化为归档流载荷列表。

    Args: rows。
    """
    return [row.to_payload() for row in rows]
