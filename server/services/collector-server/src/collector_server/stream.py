"""Redis 归档流：一个数据源一条 Stream，采集侧写、落库侧读完即删。

零业务逻辑——准入与编码归 apps/collect/archive，本模块只搬 JSON 并统一
收敛 Redis 异常。
"""

import json
import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Protocol, cast
from uuid import UUID

from redis.asyncio import Redis
from redis.exceptions import RedisError

from collectwire import TRACEPARENT_KEY
from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger

_logger = get_logger("collect.stream")

KEY_PREFIX = "collect:archive"
# 活跃归档流键集合：append 写入时登记，流排空时原子移出，避免大键空间饿死
ACTIVE_STREAMS_KEY = f"{KEY_PREFIX}:active"
# 条目载荷的字段名，与 writer 的解码一一对应
ROWS_FIELD = "rows"
# SCAN 一次取多少键。采集自己的键只有数据源那么多，不必调大
SCAN_CHUNK = 100
# 单次 keys() 最多扫多少轮；未扫完保留游标下次续扫，避免一拍长时间卡顿
MAX_SCAN_ROUNDS = 1000
# 孤立 UTF-16 代理码点：UTF-8 编码与 Postgres 均拒绝
_SURROGATES = re.compile(r"[\ud800-\udfff]")
# 安全快速路径的整数位宽上限（低于 Python 默认 4300 位及最小 640 位限制）
_FAST_INT_BITS = 2000
# 仅在流确实为空（XLEN == 0）时移出活跃集合，消除与并发 append 的竞态
_PRUNE_IF_EMPTY_SCRIPT = """
if redis.call('XLEN', KEYS[1]) == 0 then
    redis.call('SREM', KEYS[2], ARGV[1])
    return 1
end
return 0
"""


def stream_key(source_id: UUID) -> str:
    """一个数据源的归档流键。

    Args: source_id。
    """
    return f"{KEY_PREFIX}:{source_id}"


def source_of(key: str) -> UUID | None:
    """从流键取回数据源 id；不是本服务的键就给 None。

    ⚠ source_id 只存在于**键名**里，不在每一行里重复：一行历史只有六列，
    多一列就多一份写放大（COLLECT_DESIGN.md §6）。

    Args: key。
    """
    prefix, separator, tail = key.partition(f"{KEY_PREFIX}:")
    if prefix or not separator:
        return None
    try:
        return UUID(tail)
    except ValueError:
        return None


def replace_surrogates(text: str) -> str:
    """把孤立 UTF-16 代理字符替换为 U+FFFD，确保可按严格 UTF-8 编码。

    Args: text。
    """
    return _SURROGATES.sub("\ufffd", text)


def _sanitize_int(value: int) -> int | None:
    """保留可安全 JSON 序列化的整数，超位数上限时降级为 None。Args: value。"""
    if value.bit_length() <= _FAST_INT_BITS:
        return value
    try:
        json.dumps(value, allow_nan=False)
    except ValueError:
        return None
    return value


def sanitize_json_value(value: object) -> object:
    """把现场值规范化为严格 JSON 兼容且不含孤立代理字符的 Python 值。

    ⚠ 非有限浮点（NaN/±Inf）与不可严格序列化对象降级为 None，与共享层
    `timeseries.split_value` 口径对齐；普通大整数（含 Int64/UInt64）原样保留。

    Args: value。
    """
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, int):
        return _sanitize_int(value)
    if isinstance(value, str):
        return replace_surrogates(value)
    try:
        encoded = json.dumps(
            value, ensure_ascii=False, default=str, allow_nan=False
        )
    except (ValueError, TypeError, RecursionError):
        return None
    return cast("object", json.loads(replace_surrogates(encoded)))


def envelope_with_traceparent(
    rows: Sequence[Mapping[str, object]],
) -> dict[str, str]:
    """把一批行编成条目的字段表。

    ⚠ 链路必须随信封一起走：落库发生在另一拍、可能在另一个副本上，漏了它
    链路就在异步处齐断（observability §4.2）。

    Args: rows。
    """
    sanitized = [
        {
            replace_surrogates(str(field)): sanitize_json_value(item)
            for field, item in row.items()
        }
        for row in rows
    ]
    serialized = json.dumps(
        sanitized, ensure_ascii=False, default=str, allow_nan=False
    )
    return {
        ROWS_FIELD: replace_surrogates(serialized),
        TRACEPARENT_KEY: current_traceparent(),
    }


@dataclass(frozen=True)
class StreamEntry:
    """一条 Stream 条目：一批行加它的 id。id 是 XDEL 的凭据。"""

    entry_id: str
    rows: tuple[Mapping[str, Any], ...]


class ArchiveStream(Protocol):
    """归档流的读写面。真实现打 Redis，测试用进程内假件。"""

    async def append(
        self,
        source_id: UUID,
        rows: Sequence[Mapping[str, object]],
        *,
        maxlen: int,
    ) -> int: ...

    async def keys(self) -> list[str]: ...

    async def read(self, key: str, *, count: int) -> list[StreamEntry]: ...

    async def delete(self, key: str, entry_ids: Sequence[str]) -> int: ...

    async def close(self) -> None: ...


class RedisArchiveStream:
    """Redis Stream 实现。生产端与消费端共用一个连接池。"""

    def __init__(self, *, url: str, timeout_s: float = 1.0) -> None:
        """按连接串初始化。

        Args: url, timeout_s。
        """
        # pyright: ignore 的理由 —— redis-py 的 from_url 形参标成 Unknown
        self._client: Redis = (
            Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
                url,
                decode_responses=True,
                socket_timeout=timeout_s,
                socket_connect_timeout=timeout_s,
            )
        )
        self._scan_cursor = 0

    async def append(
        self,
        source_id: UUID,
        rows: Sequence[Mapping[str, object]],
        *,
        maxlen: int,
    ) -> int:
        """追加一批行并登记活跃流集合，返回追加后的流长度。

        ⚠ 必须带 traceparent：落库发生在另一拍、可能在另一个副本上，信封里
        漏了它链路就在异步处齐断（observability §4.2）。
        ⚠ `MAXLEN ~` 裁掉的是**最旧**的条目：长度顶到上限就等于在丢历史，
        所以这里把长度回给调用方去告警。

        Args: source_id, rows, maxlen。
        """
        payload = envelope_with_traceparent(rows)
        key = stream_key(source_id)
        pipeline = self._client.pipeline()
        # cast 的理由 —— redis-py 的 fields 形参用了自己的编码类型变量
        pipeline.xadd(
            key, cast("Any", payload), maxlen=maxlen, approximate=True
        )
        pipeline.sadd(ACTIVE_STREAMS_KEY, key)
        pipeline.xlen(key)
        outcome = cast("Sequence[Any]", await self._run(pipeline.execute()))
        return int(outcome[-1])

    async def keys(self) -> list[str]:
        """返回活跃集合与本轮续扫 SCAN 的归档流键并集。

        ⚠ 用活跃集合 + 有状态续扫而不是照计划列举：数据源从计划里删掉之后，
        它留在流里的行仍须落库；活跃集合保证新写入 O(1) 零饿死发现，续扫游标
        确保大键空间下的存量孤儿流在有限拍内完整扫遍。
        """
        found: dict[str, None] = dict.fromkeys(await self._active_keys())
        cursor = self._scan_cursor
        for _ in range(MAX_SCAN_ROUNDS):
            cursor, batch = await self._scan(cursor)
            self._scan_cursor = cursor
            for key in batch:
                if key != ACTIVE_STREAMS_KEY:
                    found[key] = None
            if cursor == 0:
                break
        return list(found)

    async def read(self, key: str, *, count: int) -> list[StreamEntry]:
        """从最旧的一端取若干条目，不消费也不加锁；流为空时自愈清理活跃集合。

        Args: key, count。
        """
        raw = await self._run(
            self._client.xrange(
                key, count=count
            )  # pyright: ignore[reportUnknownMemberType]
        )
        entries = cast("Sequence[Any]", raw)
        if not entries:
            await self._prune_if_empty(key)
            return []
        return [entry for item in entries if (entry := decode_entry(item))]

    async def delete(self, key: str, entry_ids: Sequence[str]) -> int:
        """删掉已经落库的条目；流排空时原子移出活跃集合。

        ⚠ 只允许在**写库成功之后**调用：反过来会在库写失败时丢数据
        （COLLECT_DESIGN.md §4.3 ⑦）。

        Args: key, entry_ids。
        """
        if not entry_ids:
            return 0
        pipeline = self._client.pipeline()
        pipeline.xdel(key, *entry_ids)
        # pyright: ignore 的理由 —— redis-py 的 eval 形参标成 Unknown
        pipeline.eval(  # pyright: ignore[reportUnknownMemberType]
            _PRUNE_IF_EMPTY_SCRIPT, 2, key, ACTIVE_STREAMS_KEY, key
        )
        outcome = cast("Sequence[Any]", await self._run(pipeline.execute()))
        return int(outcome[0])

    async def close(self) -> None:
        """关闭连接池。"""
        await self._client.aclose()

    async def _active_keys(self) -> list[str]:
        raw = await self._run(
            self._client.smembers(  # pyright: ignore[reportUnknownMemberType]
                ACTIVE_STREAMS_KEY
            )
        )
        members = cast("Sequence[Any] | set[Any]", raw)
        return sorted(
            text
            for item in members
            if (text := str(item)) != ACTIVE_STREAMS_KEY
        )

    async def _prune_if_empty(self, key: str) -> None:
        await self._run(
            # pyright: ignore 的理由 —— redis-py 的 eval 形参标成 Unknown
            self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                _PRUNE_IF_EMPTY_SCRIPT, 2, key, ACTIVE_STREAMS_KEY, key
            )
        )

    async def _scan(self, cursor: int) -> tuple[int, list[str]]:
        raw = await self._run(
            self._client.scan(  # pyright: ignore[reportUnknownMemberType]
                cursor=cursor, match=f"{KEY_PREFIX}:*", count=SCAN_CHUNK
            )
        )
        cursor_and_keys = cast("tuple[int, Sequence[Any]]", raw)
        return int(cursor_and_keys[0]), [str(key) for key in cursor_and_keys[1]]

    @staticmethod
    async def _run(awaitable: Any) -> Any:
        try:
            return await awaitable
        except RedisError as error:
            raise DependencyUnavailable(
                "归档流暂时不可用", context={"dependency": "redis"}
            ) from error


def decode_entry(item: object) -> StreamEntry | None:
    """把 XRANGE 的一项解成条目，损坏的载荷保留条目 id 供落库端删除。

    ⚠ 丢掉 id 会让 XRANGE 一直读到同一批坏条目，堵住后面的历史。

    Args: item。
    """
    if not isinstance(item, list | tuple):
        return None
    pair = cast("Sequence[object]", item)
    if not pair:
        return None
    entry_id = pair[0]
    fields = pair[1] if len(pair) > 1 else None
    if not isinstance(entry_id, str) or not isinstance(fields, dict):
        return None
    body = cast("Mapping[str, object]", fields).get(ROWS_FIELD)
    if isinstance(body, str):
        return StreamEntry(entry_id=entry_id, rows=_rows(body))
    _logger.warning(
        "archive_entry_undecodable", "归档条目的 rows 字段无效，已跳过载荷"
    )
    return StreamEntry(entry_id=entry_id, rows=())


def _rows(body: str) -> tuple[Mapping[str, Any], ...]:
    """解出条目里的行；解不出就是空批。

    Args: body。
    """
    try:
        decoded: object = json.loads(body)
    except (ValueError, RecursionError):
        _logger.warning(
            "archive_entry_undecodable", "归档条目无法解码，已跳过载荷"
        )
        return ()
    if not isinstance(decoded, list):
        return ()
    rows = cast("Sequence[object]", decoded)
    # JSON 的边界：未知类型在这里收敛成有类型的行，不许流进落库层
    return tuple(
        cast("Mapping[str, Any]", row) for row in rows if isinstance(row, dict)
    )
