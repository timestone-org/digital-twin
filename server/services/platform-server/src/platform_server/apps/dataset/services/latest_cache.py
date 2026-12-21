"""提供按台账编码缓存最新值快照与失效清理的能力。"""

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, cast

from lib.logging import get_logger
from lib.utils.timeutils import format_rfc3339, to_utc

_logger = get_logger("platform.dataset.latest_cache")

LATEST_CACHE_PREFIX = "platform:dataset:latest:"  # 台账最新值缓存键前缀
LATEST_CACHE_TTL_S = 30  # 台账最新值缓存短生存期秒数


class JsonStore(Protocol):
    """定义最新值缓存依赖的最小读写删协议。"""

    async def get_json(self, key: str) -> Any | None:
        """读取指定键的结构化缓存值。Args: key。"""
        ...

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """写入带过期时间的结构化缓存值。Args: key, value, ttl_s。"""
        ...

    async def delete(self, key: str) -> None:
        """删除指定缓存键。Args: key。"""
        ...


@dataclass(frozen=True)
class CachedLatest:
    """表示缓存在键值存储中的台账最新值快照。"""

    table_id: uuid.UUID | None
    ts: datetime | None
    raw_values: dict[str, object]
    computed: dict[str, object]
    collect_mode: str
    collect_interval_ms: int
    is_enabled: bool
    column_keys: frozenset[str]


def latest_cache_key(table_code: str) -> str:
    """生成指定台账编码对应的最新值缓存键。Args: table_code。"""
    return f"{LATEST_CACHE_PREFIX}{table_code}"


@dataclass(frozen=True)
class DatasetLatestCache:
    """封装台账最新值快照的读写与失效操作，缓存不可达时静默回退。"""

    store: JsonStore
    ttl_s: int = LATEST_CACHE_TTL_S

    async def get(self, table_code: str) -> CachedLatest | None:
        """读取指定台账的最新值缓存，未命中或失败时返回空。Args: table_code。"""
        try:
            raw = await self.store.get_json(latest_cache_key(table_code))
        except Exception as error:
            _logger.warning(
                "dataset_latest_cache_read_failed",
                "读取台账最新值缓存失败，回退数据库",
                table_code=table_code,
                error_type=type(error).__name__,
            )
            return None
        return _decode(raw)

    async def set(self, table_code: str, snapshot: CachedLatest) -> None:
        """写入指定台账的最新值缓存，写入失败时仅记日志。

        Args: table_code, snapshot。
        """
        try:
            await self.store.set_json(
                latest_cache_key(table_code),
                _encode(snapshot),
                ttl_s=self.ttl_s,
            )
        except Exception as error:
            _logger.warning(
                "dataset_latest_cache_write_failed",
                "写入台账最新值缓存失败，已跳过",
                table_code=table_code,
                error_type=type(error).__name__,
            )

    async def invalidate(self, table_code: str) -> None:
        """立即清除指定台账的最新值缓存。Args: table_code。"""
        try:
            await self.store.delete(latest_cache_key(table_code))
        except Exception as error:
            _logger.warning(
                "dataset_latest_cache_invalidate_failed",
                "清除台账最新值缓存失败，等待短过期兜底",
                table_code=table_code,
                error_type=type(error).__name__,
            )


def _encode(snapshot: CachedLatest) -> dict[str, Any]:
    """将最新值快照编码为可序列化字典。Args: snapshot。"""
    return {
        "table_id": (
            None if snapshot.table_id is None else str(snapshot.table_id)
        ),
        "ts": None if snapshot.ts is None else format_rfc3339(snapshot.ts),
        "raw_values": dict(snapshot.raw_values),
        "computed": dict(snapshot.computed),
        "collect_mode": snapshot.collect_mode,
        "collect_interval_ms": snapshot.collect_interval_ms,
        "is_enabled": snapshot.is_enabled,
        "column_keys": sorted(snapshot.column_keys),
    }


def _decode(raw: object) -> CachedLatest | None:
    """将缓存字典解码为最新值快照，形状不合法时返回空。Args: raw。"""
    if not isinstance(raw, dict):
        return None
    fields = cast(dict[str, object], raw)
    collect_mode = fields.get("collect_mode")
    interval = fields.get("collect_interval_ms")
    is_enabled = fields.get("is_enabled")
    raw_values = fields.get("raw_values")
    computed = fields.get("computed")
    columns = fields.get("column_keys")
    if (
        not isinstance(collect_mode, str)
        or isinstance(interval, bool)
        or not isinstance(interval, int)
        or not isinstance(is_enabled, bool)
        or not isinstance(raw_values, dict)
        or not isinstance(computed, dict)
        or not isinstance(columns, list)
    ):
        return None
    col_items = cast(list[object], columns)
    if not all(isinstance(key, str) for key in col_items):
        return None
    table_id = _parse_uuid(fields.get("table_id"))
    if fields.get("table_id") is not None and table_id is None:
        return None
    ts = _parse_ts(fields.get("ts"))
    if fields.get("ts") is not None and ts is None:
        return None
    return CachedLatest(
        table_id=table_id,
        ts=ts,
        raw_values=dict(cast(dict[str, Any], raw_values)),
        computed=dict(cast(dict[str, Any], computed)),
        collect_mode=collect_mode,
        collect_interval_ms=interval,
        is_enabled=is_enabled,
        column_keys=frozenset(cast(list[str], col_items)),
    )


def _parse_uuid(raw: object) -> uuid.UUID | None:
    """解析可选的 UUID 字符串。Args: raw。"""
    if raw is None or not isinstance(raw, str):
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None


def _parse_ts(raw: object) -> datetime | None:
    """解析可选的 UTC 时间字符串。Args: raw。"""
    if raw is None or not isinstance(raw, str):
        return None
    try:
        moment = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return None if moment.tzinfo is None else to_utc(moment)
