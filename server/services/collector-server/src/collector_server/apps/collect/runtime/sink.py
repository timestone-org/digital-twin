"""缓冲采集读数并按周期批量写入实时快照存储。"""

import asyncio
import contextlib
import json
from collections.abc import Mapping, Sequence
from typing import Protocol
from uuid import UUID

from collector_server.apps.collect import tuning
from collector_server.apps.collect.drivers.base import Sample, ValueSink
from collector_server.apps.collect.tuning import PlanView
from collector_server.clock import utc_now_ms
from collector_server.snapshot import SnapshotStore
from collector_server.stream import replace_surrogates, sanitize_json_value
from collectwire import (
    FIELD_QUALITY,
    FIELD_TIMESTAMP_MS,
    FIELD_VALUE,
    CollectPlan,
)
from lib.logging import get_logger
from timeseries import Quality

_logger = get_logger("collect.sink")

MIN_FLUSH_INTERVAL_MS = 50  # 快照刷新周期下限（毫秒）


class ValueBuffer:
    """缓冲单个数据源在当前窗口内的点位读数。"""

    def __init__(self) -> None:
        """初始化空的点位读数缓冲。"""
        self._values: dict[str, Sample] = {}

    def record(
        self, point_code: str, value: object, ts_ms: int, quality: Quality
    ) -> None:
        """记录一次点位读数，同一点位保留最新值。

        Args: point_code, value, ts_ms, quality。
        """
        self._values[point_code] = (value, ts_ms, quality)

    def swap(self) -> dict[str, Sample]:
        """取出当前窗口的全部读数并清空缓冲。"""
        pending, self._values = self._values, {}
        return pending

    def discard(self, point_code: str) -> None:
        """移除指定点位尚未刷新的缓冲读数。

        Args: point_code。
        """
        self._values.pop(point_code, None)

    def size(self) -> int:
        """返回当前缓冲窗口中的点位数量。"""
        return len(self._values)


def fan_out(first: ValueSink, second: ValueSink) -> ValueSink:
    """将同一条读数同步分发给两个读数接收回调。

    Args: first, second。
    """

    def record(
        point_code: str, value: object, ts_ms: int, quality: Quality
    ) -> None:
        """转发单条读数至两个下游回调。

        Args: point_code, value, ts_ms, quality。
        """
        first(point_code, value, ts_ms, quality)
        second(point_code, value, ts_ms, quality)

    return record


def encode_fields(pending: Mapping[str, Sample]) -> dict[str, str]:
    """将一窗读数编码为快照字段映射。

    Args: pending。
    """
    return {
        replace_surrogates(point_code): replace_surrogates(
            json.dumps(
                {
                    FIELD_VALUE: sanitize_json_value(value),
                    FIELD_TIMESTAMP_MS: ts_ms,
                    FIELD_QUALITY: quality,
                },
                ensure_ascii=False,
                separators=(",", ":"),
                default=str,
                allow_nan=False,
            )
        )
        for point_code, (value, ts_ms, quality) in pending.items()
    }


class SnapshotLiveness(Protocol):
    """定义快照写入所需的租约与数据源在线状态查询接口。"""

    @property
    def is_leader(self) -> bool:
        """返回当前实例是否持有租约。"""
        ...

    def is_online(self, source_id: UUID) -> bool:
        """返回指定数据源当前是否在线。

        Args: source_id。
        """
        ...


class SnapshotSink:
    """管理全部数据源的快照缓冲并按周期刷新到快照存储。"""

    def __init__(
        self,
        *,
        store: SnapshotStore,
        interval_ms: int,
        ttl_s: int,
        plan: PlanView | None = None,
    ) -> None:
        """初始化快照写入器及其默认刷新配置。

        Args: store, interval_ms, ttl_s, plan。
        """
        self._store = store
        self._interval_ms = interval_ms
        self._ttl_s = ttl_s
        self._plan = plan
        self._liveness: SnapshotLiveness | None = None
        self._buffers: dict[UUID, ValueBuffer] = {}
        self._invalidations: dict[UUID, dict[str, Sample]] = {}
        self._plan_version: str | None = None
        self._planned_points: dict[UUID, frozenset[str]] = {}
        self._reconciled_points: dict[UUID, frozenset[str]] = {}
        self._lock = asyncio.Lock()
        self._stopped = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._dropped = 0

    @property
    def dropped(self) -> int:
        """返回因写入失败累计丢弃的读数条数。"""
        return self._dropped

    def bind_liveness(self, liveness: SnapshotLiveness) -> None:
        """绑定运行状态查询对象供快照续期与清理使用。

        Args: liveness。
        """
        self._liveness = liveness

    def sink_for(self, source_id: UUID) -> ValueSink:
        """获取指定数据源的读数写入回调。

        Args: source_id。
        """
        buffer = self._buffers.setdefault(source_id, ValueBuffer())
        return buffer.record

    def invalidate_point(self, source_id: UUID, point_code: str) -> None:
        """将指定数据源的某个点位标记为坏质量。

        Args: source_id, point_code。
        """
        if self._holds_lease():
            buffer = self._buffers.setdefault(source_id, ValueBuffer())
            buffer.discard(point_code)
            self._invalidations.setdefault(source_id, {})[point_code] = (
                None,
                utc_now_ms(),
                "bad",
            )

    async def start(self) -> None:
        """启动周期性快照刷新循环。"""
        self._stopped.clear()
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        """停止刷新循环并冲刷剩余缓冲读数。"""
        self._stopped.set()
        task, self._task = self._task, None
        if task is not None:
            await task
        await self.flush_once()

    def discard_windows(self) -> None:
        """丢弃当前缓冲窗口读数并保留数据源标识供后续清理。"""
        self._buffers = {source: ValueBuffer() for source in self._buffers}
        self._invalidations.clear()
        self._reconciled_points.clear()

    async def flush_once(self) -> None:
        """执行一次快照清理、批量写入与保活续期。"""
        async with self._lock:
            lease_token = self._store.lease_token
            if lease_token is None or not self._holds_lease():
                self._reconciled_points.clear()
                return
            wanted = self._plan_points()
            await self._prune(wanted, lease_token)
            if not self._owns_window(lease_token):
                return
            wanted = self._plan_points()
            invalidations = self._take_invalidations()
            pending: dict[UUID, dict[str, Sample]] = {}
            quiet: list[UUID] = []
            for source_id, buffer in list(self._buffers.items()):
                window = buffer.swap()
                invalid = invalidations.get(source_id)
                if invalid:
                    window = invalid | window
                if wanted is not None:
                    point_codes = wanted.get(source_id)
                    if point_codes is None:
                        continue
                    window = {
                        code: sample
                        for code, sample in window.items()
                        if code in point_codes
                    }
                if window:
                    pending[source_id] = window
                else:
                    quiet.append(source_id)
            if not await self._write(
                pending, invalidations, lease_token
            ) and self._owns_window(lease_token):
                self._retry_invalidations(invalidations)
            await self._keepalive(quiet, lease_token)

    def _take_invalidations(self) -> dict[UUID, dict[str, Sample]]:
        """取出当前待写入的点位失效标记。"""
        pending, self._invalidations = self._invalidations, {}
        return pending if self._holds_lease() else {}

    def _retry_invalidations(
        self, pending: Mapping[UUID, dict[str, Sample]]
    ) -> None:
        """在写入失败后将失效标记合并回待重试集合。

        Args: pending。
        """
        if self._holds_lease():
            for source_id, invalid in pending.items():
                self._invalidations[source_id] = (
                    invalid | self._invalidations.get(source_id, {})
                )

    async def _keepalive(
        self, source_ids: Sequence[UUID], lease_token: str
    ) -> None:
        """为当前窗口无新读数的在线数据源续期快照存活时间。

        Args: source_ids, lease_token。
        """
        if not self._owns_window(lease_token):
            return
        if self._plan is not None and self._current_plan() is None:
            return
        liveness = self._liveness
        if liveness is not None:
            source_ids = [sid for sid in source_ids if liveness.is_online(sid)]
        if not source_ids:
            return
        try:
            await self._store.touch(
                source_ids, ttl_s=self._ttl_s_now(), lease_token=lease_token
            )
        except Exception as error:
            _logger.warning(
                "snapshot_keepalive_failed",
                "快照续期失败，静默的数据源可能在 TTL 到期后暂时读不到",
                sources=len(source_ids),
                error_type=type(error).__name__,
            )

    def _plan_points(self) -> dict[UUID, frozenset[str]] | None:
        """按计划版本获取各数据源的点位编码集合。"""
        plan = self._current_plan()
        if plan is None:
            return None
        if plan.version != self._plan_version:
            self._planned_points = {
                source.source_id: frozenset(p.point_code for p in source.points)
                for source in plan.sources
            }
            self._plan_version = plan.version
        return self._planned_points

    async def _prune(
        self, wanted: Mapping[UUID, frozenset[str]] | None, lease_token: str
    ) -> None:
        """按当前计划清理停采的数据源与点位快照。

        Args: wanted, lease_token。
        """
        if wanted is None:
            self._reconciled_points.clear()
            return
        for source_id in list(self._buffers):
            if not self._owns_window(lease_token):
                return
            point_codes = wanted.get(source_id)
            if point_codes is None:
                self._reconciled_points.pop(source_id, None)
                await self._forget(source_id, lease_token)
                continue
            reconciled = self._reconciled_points.get(source_id)
            if reconciled is point_codes:
                continue
            if reconciled == point_codes:
                self._reconciled_points[source_id] = point_codes
            else:
                await self._retain_points(source_id, point_codes, lease_token)

    async def _retain_points(
        self, source_id: UUID, point_codes: frozenset[str], lease_token: str
    ) -> None:
        """清理指定数据源中已停采点位的快照字段。

        Args: source_id, point_codes, lease_token。
        """
        try:
            await self._store.retain_fields(
                source_id, point_codes, lease_token=lease_token
            )
        except Exception as error:
            _logger.warning(
                "snapshot_field_cleanup_failed",
                "无法清除停采点位的快照字段，下一轮继续",
                source_id=str(source_id),
                error_type=type(error).__name__,
            )
            return
        if self._owns_window(lease_token):
            self._reconciled_points[source_id] = point_codes

    async def _forget(self, source_id: UUID, lease_token: str) -> None:
        """移除停采数据源的缓冲并删除其快照。

        Args: source_id, lease_token。
        """
        self._buffers.pop(source_id, None)
        self._invalidations.pop(source_id, None)
        try:
            await self._store.drop(source_id, lease_token=lease_token)
        except Exception as error:
            _logger.warning(
                "snapshot_drop_failed",
                "停采数据源的快照没能删掉，改由 TTL 到期回收",
                source_id=str(source_id),
                error_type=type(error).__name__,
            )
            return
        _logger.info(
            "snapshot_dropped",
            "数据源已退出计划，快照已清除",
            source_id=str(source_id),
        )

    async def _write(
        self,
        pending: Mapping[UUID, Mapping[str, Sample]],
        invalidations: Mapping[UUID, dict[str, Sample]],
        lease_token: str,
    ) -> bool:
        """整批写入当前窗口各数据源的快照读数，返回是否成功。

        Args: pending, invalidations, lease_token。
        """
        if not pending:
            return True
        try:
            await self._store.write_many(
                {
                    source_id: encode_fields(window)
                    for source_id, window in pending.items()
                },
                ttl_s=self._ttl_s_now(),
                lease_token=lease_token,
            )
        except Exception as error:
            dropped = sum(
                sample is not invalidations.get(source_id, {}).get(code)
                for source_id, window in pending.items()
                for code, sample in window.items()
            )
            self._dropped += dropped
            _logger.error(
                "snapshot_write_failed",
                "快照写入失败，读数已丢弃，点位失效标记将重试",
                sources=len(pending),
                dropped=dropped,
                dropped_total=self._dropped,
                error_type=type(error).__name__,
            )
            return False
        return True

    async def _loop(self) -> None:
        """按当前周期持续执行快照刷新直至停止。"""
        while not self._stopped.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(
                    self._stopped.wait(), timeout=self._interval_s_now()
                )
            await self.flush_once()

    def _interval_s_now(self) -> float:
        """返回当前生效的快照刷新周期秒数。"""
        override = tuning.int_param(
            self._current_plan(),
            tuning.SECTION_COLLECT,
            tuning.KEY_SNAPSHOT_FLUSH_MS,
        )
        interval_ms = override if override is not None else self._interval_ms
        return max(interval_ms, MIN_FLUSH_INTERVAL_MS) / 1000

    def _ttl_s_now(self) -> int:
        """返回当前生效的快照存活期秒数。"""
        override = tuning.int_param(
            self._current_plan(),
            tuning.SECTION_COLLECT,
            tuning.KEY_SNAPSHOT_TTL_S,
        )
        return override if override is not None else self._ttl_s

    def _current_plan(self) -> CollectPlan | None:
        """返回当前生效的采集计划，未绑定计划视图时为空。"""
        return None if self._plan is None else self._plan.current

    def _holds_lease(self) -> bool:
        """判断当前实例是否仍持有采集租约。"""
        return self._liveness is None or self._liveness.is_leader

    def _owns_window(self, lease_token: str) -> bool:
        """判断当前实例是否仍持有指定租约令牌对应的写入权。

        Args: lease_token。
        """
        return self._holds_lease() and self._store.lease_token == lease_token
