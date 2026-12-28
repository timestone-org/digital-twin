"""提供大屏台账绑定键解析与周期聚合陈旧窗口判定的无状态原语。"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

__all__ = [
    "AGGREGATE_COLLECT_MODE",
    "AGGREGATE_STALE_TOLERANCE_MS",
    "DATASET_KEY_PARTS",
    "DATASET_KEY_PREFIX",
    "DISABLED_STALE_DEADLINE",
    "compute_aggregate_stale_at",
    "is_aggregate_stale",
    "parse_dataset_key",
]

DATASET_KEY_PREFIX = "ds"  # 台账键协议前缀
DATASET_KEY_PARTS = 3  # 台账键标准分段数（ds:<code>:<column>）
AGGREGATE_COLLECT_MODE = "aggregate"  # 周期聚合采集模式字面量
AGGREGATE_STALE_TOLERANCE_MS = 60_000  # 聚合台账陈旧容差毫秒数
DISABLED_STALE_DEADLINE = datetime(1970, 1, 1, tzinfo=UTC)  # 禁用态陈旧截止时刻


def parse_dataset_key(
    raw: object, *, should_strip: bool = False
) -> tuple[str, str] | None:
    """解析 `ds:<code>:<column>` 台账绑定键，格式非法时返回 None。

    Args: raw, should_strip。
    """
    if not isinstance(raw, str):
        return None
    parts = raw.split(":")
    if len(parts) != DATASET_KEY_PARTS or parts[0] != DATASET_KEY_PREFIX:
        return None
    code = parts[1].strip() if should_strip else parts[1]
    column = parts[2].strip() if should_strip else parts[2]
    if not code or not column:
        return None
    return code, column


def _aggregate_stale_window_ms(collect_interval_ms: int) -> int:
    """计算周期聚合台账的陈旧判定窗口毫秒数。Args: collect_interval_ms。"""
    return collect_interval_ms * 2 + AGGREGATE_STALE_TOLERANCE_MS


def compute_aggregate_stale_at(
    ts: datetime | None,
    *,
    collect_mode: str,
    collect_interval_ms: int,
    is_enabled: bool,
) -> datetime | None:
    """计算周期聚合台账最新值的陈旧截止时刻，非聚合或无样本返回 None。

    Args: ts, collect_mode, collect_interval_ms, is_enabled。
    """
    if ts is None or collect_mode != AGGREGATE_COLLECT_MODE:
        return None
    if not is_enabled:
        return DISABLED_STALE_DEADLINE
    return ts + timedelta(
        milliseconds=_aggregate_stale_window_ms(collect_interval_ms)
    )


def is_aggregate_stale(
    ts: datetime | None,
    *,
    collect_mode: str,
    collect_interval_ms: int,
    is_enabled: bool,
    now_ms: int,
) -> bool:
    """判定周期聚合台账样本在给定当前毫秒时刻下是否已陈旧。

    Args: ts, collect_mode, collect_interval_ms, is_enabled, now_ms。
    """
    if ts is None or collect_mode != AGGREGATE_COLLECT_MODE:
        return False
    if not is_enabled:
        return True
    deadline_ms = int(ts.timestamp() * 1000) + _aggregate_stale_window_ms(
        collect_interval_ms
    )
    return now_ms > deadline_ms
