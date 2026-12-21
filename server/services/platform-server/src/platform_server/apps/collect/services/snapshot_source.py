"""点位快照读取能力，键与字段形状以 collectwire 为准（ADR-0017）。"""

import json
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Protocol, cast
from uuid import UUID

from redis.asyncio import Redis
from redis.exceptions import RedisError

from collectwire import (
    COLLECT_LEASE_KEY,
    FIELD_QUALITY,
    FIELD_TIMESTAMP_MS,
    FIELD_VALUE,
    SNAPSHOT_REVS_KEY,
    snapshot_key,
    snapshot_owner_stamp,
    snapshot_owners_key,
)
from lib.errors import DependencyUnavailable
from lib.logging import get_logger
from timeseries import (
    InvalidNodeKey,
    Quality,
    compose_node_key,
    normalize_quality,
    split_node_key,
)

_logger = get_logger("platform.collect.snapshot")


@dataclass(frozen=True)
class PointReading:
    """单个点位的当前快照读数。"""

    value: object
    timestamp_ms: int
    quality: Quality
    is_current: bool = True


@dataclass(frozen=True)
class SnapshotRevisions:
    """当前采集租约令牌与各数据源快照版本号映射。"""

    lease_token: str | None
    by_source: Mapping[UUID, str | None]


class SnapshotSource(Protocol):
    """点位快照读侧接口协议。"""

    async def read(self, node_keys: Sequence[str]) -> dict[str, PointReading]:
        """批量读取指定点位的当前读数。Args: node_keys。"""
        ...

    async def ping(self) -> bool:
        """检测快照存储连通性。"""
        ...

    async def close(self) -> None:
        """关闭快照读取器并释放资源。"""
        ...


class RedisSnapshotSource:
    """基于缓存服务的点位快照读取器。"""

    def __init__(self, *, url: str, timeout_s: float = 1.0) -> None:
        """初始化快照读取器连接配置。Args: url, timeout_s。"""
        self._client: Redis = (
            Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
                url,
                decode_responses=True,
                socket_timeout=timeout_s,
                socket_connect_timeout=timeout_s,
            )
        )

    async def read(self, node_keys: Sequence[str]) -> dict[str, PointReading]:
        """批量读取点位当前读数，缺失点位不出现在结果中。Args: node_keys。"""
        grouped = group_by_source(node_keys)
        if not grouped:
            return {}
        pipeline = self._client.pipeline(transaction=True)
        pipeline.get(COLLECT_LEASE_KEY)
        for source_id, codes in grouped.items():
            pipeline.hmget(snapshot_key(source_id), list(codes))
            pipeline.hmget(snapshot_owners_key(source_id), list(codes))
        rows: list[Any] = await self._run(pipeline.execute())
        payloads = rows[1::2]
        owned = _owned_keys(grouped, payloads, rows[2::2], rows[0])
        return {
            key: replace(reading, is_current=key in owned)
            for key, reading in decode_rows(grouped, payloads).items()
        }

    async def revisions(self, source_ids: Sequence[UUID]) -> SnapshotRevisions:
        """批量读取当前采集租约令牌及指定数据源快照版本号。

        Args: source_ids。
        """
        unique = list(dict.fromkeys(source_ids))
        if not unique:
            return SnapshotRevisions(lease_token=None, by_source={})
        pipeline = self._client.pipeline(transaction=True)
        pipeline.get(COLLECT_LEASE_KEY)
        pipeline.hmget(SNAPSHOT_REVS_KEY, [str(sid) for sid in unique])
        rows: list[Any] = await self._run(pipeline.execute())
        lease = rows[0] if isinstance(rows[0], str) and rows[0] else None
        raw_revs: list[object] = (
            cast(list[object], rows[1]) if isinstance(rows[1], list) else []
        )
        by_source = {
            sid: (raw if isinstance(raw, str) and raw else None)
            for sid, raw in zip(unique, raw_revs, strict=False)
        }
        return SnapshotRevisions(lease_token=lease, by_source=by_source)

    async def ping(self) -> bool:
        """检测快照存储连通性。"""
        try:
            await self._client.ping()  # pyright: ignore[reportUnknownMemberType]
        except RedisError as error:
            _logger.warning("redis_ping_failed", "Redis 不可达", error=error)
            return False
        return True

    async def close(self) -> None:
        """关闭快照读取器并释放连接资源。"""
        await self._client.aclose()

    @staticmethod
    async def _run(awaitable: Any) -> Any:
        """执行快照存储请求并转换依赖异常。Args: awaitable。"""
        try:
            return await awaitable
        except RedisError as error:
            raise DependencyUnavailable(
                "缓存服务暂时不可用", context={"dependency": "redis"}
            ) from error


def group_by_source(node_keys: Iterable[str]) -> dict[UUID, tuple[str, ...]]:
    """将合法点位标识按数据源分组并去重排序。Args: node_keys。"""
    grouped: dict[UUID, set[str]] = {}
    for node_key in node_keys:
        try:
            source_id, point_code = split_node_key(node_key)
        except InvalidNodeKey:
            _logger.warning(
                "node_key_malformed", "点位身份形状不合法，本次取值跳过它"
            )
            continue
        grouped.setdefault(source_id, set()).add(point_code)
    return {
        source_id: tuple(sorted(codes)) for source_id, codes in grouped.items()
    }


def _owned_keys(
    grouped: Mapping[UUID, tuple[str, ...]],
    payloads: Sequence[Sequence[object]],
    owners: Sequence[Sequence[object]],
    lease_token: object,
) -> set[str]:
    """核对点位读数与当前采集租约属主是否匹配。

    Args: grouped, payloads, owners, lease_token。
    """
    if not isinstance(lease_token, str) or not lease_token:
        return set()
    return {
        compose_node_key(source_id, code)
        for (source_id, codes), raws, stamps in zip(
            grouped.items(), payloads, owners, strict=True
        )
        for code, raw, stamp in zip(codes, raws, stamps, strict=True)
        if isinstance(raw, str)
        and stamp == snapshot_owner_stamp(lease_token, raw)
    }


def decode_rows(
    grouped: Mapping[UUID, tuple[str, ...]], rows: Sequence[Any]
) -> dict[str, PointReading]:
    """将批量原始记录解码为按点位标识索引的读数映射。

    Args: grouped, rows。
    """
    readings: dict[str, PointReading] = {}
    for (source_id, codes), values in zip(grouped.items(), rows, strict=False):
        for point_code, raw in zip(codes, values, strict=False):
            reading = decode_reading(raw)
            if reading is not None:
                readings[compose_node_key(source_id, point_code)] = reading
    return readings


def decode_reading(raw: object) -> PointReading | None:
    """将单条原始快照记录解码为读数对象。Args: raw。"""
    if not isinstance(raw, str):
        return None
    try:
        parsed: object = json.loads(raw)
    except json.JSONDecodeError:
        _logger.warning("snapshot_value_corrupt", "快照值不是合法 JSON")
        return None
    if not isinstance(parsed, dict):
        return None
    fields = cast("dict[str, Any]", parsed)
    timestamp_ms = fields.get(FIELD_TIMESTAMP_MS)
    if not isinstance(timestamp_ms, int):
        _logger.warning("snapshot_value_corrupt", "快照值缺采样时刻")
        return None
    return PointReading(
        value=fields.get(FIELD_VALUE),
        timestamp_ms=timestamp_ms,
        quality=normalize_quality(fields.get(FIELD_QUALITY)),
    )
