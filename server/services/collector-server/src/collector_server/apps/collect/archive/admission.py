"""归档准入判定模块：判断采样读数是否应归档及订阅心跳补发时机。

口径见 docs/COLLECT_DESIGN.md §4.3 的 ③ 与 ③'。
"""

import math
from dataclasses import dataclass, replace
from uuid import UUID

from collector_server.apps.collect.drivers.base import Sample
from collector_server.clock import Clock, utc_now_ms
from collectwire import CollectPlan
from timeseries import Quality

PointKey = tuple[UUID, str]


@dataclass(frozen=True)
class ArchivePolicy:
    """单个点位的归档准入策略参数。"""

    archive_enabled: bool = True
    deadband: float = 0.0
    max_interval_ms: int = 0


DEFAULT_POLICY = ArchivePolicy()  # 未知点位默认归档策略
DISABLED_POLICY = ArchivePolicy(archive_enabled=False)  # 禁用归档策略


def policies_of(plan: CollectPlan) -> dict[PointKey, ArchivePolicy]:
    """将采集计划转换为按点位索引的归档策略映射。

    Args: plan。
    """
    return {
        (source.source_id, point.point_code): ArchivePolicy(
            archive_enabled=point.archive_enabled,
            deadband=point.deadband,
            max_interval_ms=point.archive_max_interval_ms,
        )
        for source in plan.sources
        for point in source.points
    }


def is_beyond_deadband(
    previous: object, value: object, deadband: float
) -> bool:
    """判断两次读数的变化幅度是否超过死区阈值。

    Args: previous, value, deadband。
    """
    if isinstance(previous, bool) or isinstance(value, bool):
        return previous != value
    if isinstance(previous, int) and isinstance(value, int):
        return abs(value - previous) > deadband
    if isinstance(previous, int | float) and isinstance(value, int | float):
        return _is_float_pair_beyond_deadband(previous, value, deadband)
    return previous != value


def _is_float_pair_beyond_deadband(
    previous: int | float, value: int | float, deadband: float
) -> bool:
    """判断含浮点读数的两次采样差值是否超过死区阈值。

    Args: previous, value, deadband。
    """
    if (isinstance(previous, float) and not math.isfinite(previous)) or (
        isinstance(value, float) and not math.isfinite(value)
    ):
        return not (
            isinstance(previous, float)
            and isinstance(value, float)
            and math.isnan(previous)
            and math.isnan(value)
        ) and (previous != value)
    if deadband == 0.0:
        return previous != value
    try:
        return abs(float(value) - float(previous)) > deadband
    except OverflowError:
        return True


@dataclass(frozen=True)
class _Baseline:
    """点位上一条已归档读数及心跳计算基准。"""

    value: object
    ts_ms: int
    quality: Quality
    source_ts_ms: int
    anchor_ts_ms: int
    anchor_at_ms: int


class AdmissionGate:
    """按归档策略管理点位准入判定、已归档基线与最近观测记录。"""

    def __init__(self, *, clock: Clock = utc_now_ms) -> None:
        """初始化归档准入判定器。

        Args: clock。
        """
        self._clock = clock
        self._archived: dict[PointKey, _Baseline] = {}
        self._seen: dict[PointKey, Sample] = {}

    def admit(
        self,
        key: PointKey,
        policy: ArchivePolicy,
        sample: Sample,
        *,
        is_polling: bool = False,
    ) -> Sample | None:
        """按准入策略判定读数是否应归档，应归档时返回对应读数。

        Args: key, policy, sample, is_polling。
        """
        seen = self._seen.get(key)
        self._seen[key] = sample
        if not policy.archive_enabled:
            self._archived.pop(key, None)
            return None
        now_ms = self._clock()
        previous = self._archived.get(key)
        value, ts_ms, quality = sample
        if previous is None:
            if is_polling and sample == seen and quality != "bad":
                sample = (value, max(ts_ms, now_ms), quality)
        elif not self._is_due(previous, sample, policy, is_polling=is_polling):
            if not is_polling or not self._poll_due(
                previous, policy, quality, now_ms
            ):
                return None
            sample = (value, now_ms, quality)
        self._archived[key] = self._baseline_of(
            sample, policy, now_ms, source_ts_ms=ts_ms
        )
        return sample

    def heartbeat(
        self, key: PointKey, policy: ArchivePolicy, now_ms: int
    ) -> Sample | None:
        """为已启用归档的订阅点位生成首值或到期心跳读数。

        Args: key, policy, now_ms。
        """
        baseline = self._archived.get(key)
        seen = self._seen.get(key)
        if seen is None or not policy.archive_enabled:
            return None
        value, _, quality = seen
        if baseline is None:
            if quality == "bad":
                return None
            sample = (value, now_ms, quality)
            self._archived[key] = self._baseline_of(sample, policy, now_ms)
            return sample
        if policy.max_interval_ms <= 0:
            return None
        slots = (now_ms - baseline.anchor_at_ms) // policy.max_interval_ms
        ts_ms = baseline.anchor_ts_ms + slots * policy.max_interval_ms
        if ts_ms <= baseline.ts_ms:
            return None
        self._archived[key] = replace(
            baseline, value=value, ts_ms=ts_ms, quality=quality
        )
        return (value, ts_ms, quality)

    def seen_keys(self) -> list[PointKey]:
        """返回当前已记录观测值的点位键快照列表。"""
        return list(self._seen)

    def forget_seen(self, key: PointKey) -> None:
        """清除指定点位的最近观测记录并保留归档基线。

        Args: key。
        """
        self._seen.pop(key, None)

    def invalidate(self, key: PointKey) -> None:
        """丢弃指定点位的最近观测记录与归档基线。

        Args: key。
        """
        self._seen.pop(key, None)
        self._archived.pop(key, None)

    def retain(
        self,
        keys: frozenset[PointKey],
        *,
        archive_keys: frozenset[PointKey] | None = None,
    ) -> None:
        """仅保留指定集合内的点位观测记录与归档基线。

        Args: keys, archive_keys。
        """
        active = keys if archive_keys is None else archive_keys
        for key in [key for key in self._archived if key not in active]:
            del self._archived[key]
        for key in [key for key in self._seen if key not in keys]:
            del self._seen[key]

    def size(self) -> int:
        """返回当前维护归档基线的点位数量。"""
        return len(self._archived)

    @staticmethod
    def _baseline_of(
        sample: Sample,
        policy: ArchivePolicy,
        now_ms: int,
        *,
        source_ts_ms: int | None = None,
    ) -> _Baseline:
        """根据刚归档的读数构造新的归档基线与心跳锚点。

        Args: sample, policy, now_ms, source_ts_ms。
        """
        value, ts_ms, quality = sample
        is_fresh = abs(now_ms - ts_ms) <= policy.max_interval_ms
        return _Baseline(
            value=value,
            ts_ms=ts_ms,
            quality=quality,
            source_ts_ms=ts_ms if source_ts_ms is None else source_ts_ms,
            anchor_ts_ms=ts_ms if is_fresh else now_ms,
            anchor_at_ms=now_ms,
        )

    @staticmethod
    def _is_due(
        previous: _Baseline,
        sample: Sample,
        policy: ArchivePolicy,
        *,
        is_polling: bool,
    ) -> bool:
        """判断非首值读数是否满足质量变化、心跳到期或死区超限条件。

        Args: previous, sample, policy, is_polling。
        """
        value, ts_ms, quality = sample
        if quality != previous.quality:
            return True
        if (
            policy.max_interval_ms > 0
            and ts_ms
            - (previous.source_ts_ms if is_polling else previous.ts_ms)
            >= policy.max_interval_ms
        ):
            return True
        return is_beyond_deadband(previous.value, value, policy.deadband)

    @staticmethod
    def _poll_due(
        previous: _Baseline,
        policy: ArchivePolicy,
        quality: Quality,
        now_ms: int,
    ) -> bool:
        """判断轮询读数是否达到心跳周期且具备新时间戳。

        Args: previous, policy, quality, now_ms。
        """
        return (
            quality != "bad"
            and policy.max_interval_ms > 0
            and now_ms - previous.anchor_at_ms >= policy.max_interval_ms
            and now_ms != previous.ts_ms
        )
