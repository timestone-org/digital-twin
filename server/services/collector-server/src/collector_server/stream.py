"""提供采集归档流的写入、发现、读取与清理能力。"""

import json
import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Protocol, cast
from uuid import UUID

from redis.asyncio import Redis

from collector_server.redis_client import resolve_redis_client, run_redis
from collectwire import TRACEPARENT_KEY
from lib.logging import current_traceparent, get_logger

_logger = get_logger("collect.stream")
_UNAVAILABLE_MESSAGE = "归档流暂时不可用"  # 归档流不可用错误提示

KEY_PREFIX = "collect:archive"  # 归档流键名前缀
ACTIVE_STREAMS_KEY = f"{KEY_PREFIX}:active"  # 活跃归档流键集合
ROWS_FIELD = "rows"  # 归档条目载荷字段名
SCAN_CHUNK = 100  # 单次扫描归档键的建议数量
MAX_SCAN_ROUNDS = 1000  # 单次发现最多执行的扫描轮数
_SURROGATES = re.compile(r"[\ud800-\udfff]")  # 孤立 UTF-16 代理字符正则
_FAST_INT_BITS = 2000  # 整数快速序列化位宽阈值
# 流为空时移出活跃集合的脚本
_PRUNE_IF_EMPTY_SCRIPT = """
if redis.call('XLEN', KEYS[1]) == 0 then
    redis.call('SREM', KEYS[2], ARGV[1])
    return 1
end
return 0
"""


def stream_key(source_id: UUID) -> str:
    """生成指定数据源对应的归档流键名。Args: source_id。"""
    return f"{KEY_PREFIX}:{source_id}"


def source_of(key: str) -> UUID | None:
    """从归档流键名中解析数据源标识。Args: key。"""
    prefix, separator, tail = key.partition(f"{KEY_PREFIX}:")
    if prefix or not separator:
        return None
    try:
        return UUID(tail)
    except ValueError:
        return None


def replace_surrogates(text: str) -> str:
    """替换文本中的孤立代理字符以确保 UTF-8 兼容。Args: text。"""
    return _SURROGATES.sub("\ufffd", text)


def safe_json_default(value: object) -> str:
    """将非原生 JSON 对象转为不含孤立代理字符的文本。Args: value。"""
    return replace_surrogates(str(value))


def _sanitize_int(value: int) -> int | None:
    """保留可安全序列化的整数，超限时返回空值。Args: value。"""
    if value.bit_length() <= _FAST_INT_BITS:
        return value
    try:
        json.dumps(value, allow_nan=False)
    except ValueError:
        return None
    return value


def sanitize_json_value(value: object) -> object:
    """将采集值规范化为严格 JSON 兼容值。Args: value。"""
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
            value,
            ensure_ascii=False,
            default=safe_json_default,
            allow_nan=False,
        )
    except (ValueError, TypeError, RecursionError):
        return None
    return cast("object", json.loads(replace_surrogates(encoded)))


def envelope_with_traceparent(
    rows: Sequence[Mapping[str, object]],
) -> dict[str, str]:
    """将一批归档行封装为带链路追踪上下文的条目载荷。Args: rows。"""
    sanitized = [
        {
            replace_surrogates(str(field)): sanitize_json_value(item)
            for field, item in row.items()
        }
        for row in rows
    ]
    serialized = json.dumps(
        sanitized,
        ensure_ascii=False,
        default=safe_json_default,
        allow_nan=False,
    )
    return {
        ROWS_FIELD: serialized,
        TRACEPARENT_KEY: current_traceparent(),
    }


@dataclass(frozen=True)
class StreamEntry:
    """表示一条归档流条目及其携带的数据行。"""

    entry_id: str
    rows: tuple[Mapping[str, Any], ...]


class ArchiveStream(Protocol):
    """定义归档流读写与清理协议。"""

    async def append(
        self,
        source_id: UUID,
        rows: Sequence[Mapping[str, object]],
        *,
        maxlen: int,
    ) -> int:
        """向指定数据源归档流追加一批数据行。Args: source_id, rows, maxlen。"""
        ...

    async def keys(self) -> list[str]:
        """列举当前待消费的归档流键名。"""
        ...

    async def read(self, key: str, *, count: int) -> list[StreamEntry]:
        """从指定归档流最旧端读取若干条目。Args: key, count。"""
        ...

    async def delete(self, key: str, entry_ids: Sequence[str]) -> int:
        """删除指定归档流中已消费完成的条目。Args: key, entry_ids。"""
        ...

    async def close(self) -> None:
        """关闭归档流连接资源。"""
        ...


class RedisArchiveStream:
    """提供归档流的远程队列读写实现。"""

    def __init__(
        self,
        *,
        url: str | None = None,
        client: Redis | None = None,
        timeout_s: float = 1.0,
    ) -> None:
        """初始化归档流客户端。Args: url, client, timeout_s。"""
        self._client, self._owns_client = resolve_redis_client(
            url=url, client=client, timeout_s=timeout_s
        )
        self._scan_cursor = 0

    async def append(
        self,
        source_id: UUID,
        rows: Sequence[Mapping[str, object]],
        *,
        maxlen: int,
    ) -> int:
        """追加一批归档数据行并登记活跃流，返回当前流长度。

        Args: source_id, rows, maxlen。
        """
        payload = envelope_with_traceparent(rows)
        key = stream_key(source_id)
        pipeline = self._client.pipeline()
        pipeline.xadd(
            key, cast("Any", payload), maxlen=maxlen, approximate=True
        )
        pipeline.sadd(ACTIVE_STREAMS_KEY, key)
        pipeline.xlen(key)
        outcome = cast(
            "Sequence[Any]",
            await run_redis(pipeline.execute(), _UNAVAILABLE_MESSAGE),
        )
        return int(outcome[-1])

    async def keys(self) -> list[str]:
        """返回当前待检查的活跃及续扫归档流键列表。"""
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
        """从归档流最旧端读取条目并在流为空时清理活跃标记。

        Args: key, count。
        """
        raw = await run_redis(
            self._client.xrange(
                key, count=count
            ),  # pyright: ignore[reportUnknownMemberType]
            _UNAVAILABLE_MESSAGE,
        )
        entries = cast("Sequence[Any]", raw)
        if not entries:
            await self._prune_if_empty(key)
            return []
        return [entry for item in entries if (entry := decode_entry(item))]

    async def delete(self, key: str, entry_ids: Sequence[str]) -> int:
        """删除已落库的归档条目并在流排空时移出活跃集合。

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
        outcome = cast(
            "Sequence[Any]",
            await run_redis(pipeline.execute(), _UNAVAILABLE_MESSAGE),
        )
        return int(outcome[0])

    async def close(self) -> None:
        """在独占客户端连接时关闭归档流连接资源。"""
        if self._owns_client:
            await self._client.aclose()

    async def _active_keys(self) -> list[str]:
        """读取活跃归档流集合中的有效键名列表。"""
        raw = await run_redis(
            self._client.smembers(  # pyright: ignore[reportUnknownMemberType]
                ACTIVE_STREAMS_KEY
            ),
            _UNAVAILABLE_MESSAGE,
        )
        members = cast("Sequence[Any] | set[Any]", raw)
        return sorted(
            text
            for item in members
            if (text := str(item)) != ACTIVE_STREAMS_KEY
        )

    async def _prune_if_empty(self, key: str) -> None:
        """在归档流为空时原子移除其活跃集合登记。Args: key。"""
        await run_redis(
            # pyright: ignore 的理由 —— redis-py 的 eval 形参标成 Unknown
            self._client.eval(  # pyright: ignore[reportUnknownMemberType]
                _PRUNE_IF_EMPTY_SCRIPT, 2, key, ACTIVE_STREAMS_KEY, key
            ),
            _UNAVAILABLE_MESSAGE,
        )

    async def _scan(self, cursor: int) -> tuple[int, list[str]]:
        """执行单轮归档流键扫描并返回新游标与键列表。Args: cursor。"""
        raw = await run_redis(
            self._client.scan(  # pyright: ignore[reportUnknownMemberType]
                cursor=cursor, match=f"{KEY_PREFIX}:*", count=SCAN_CHUNK
            ),
            _UNAVAILABLE_MESSAGE,
        )
        cursor_and_keys = cast("tuple[int, Sequence[Any]]", raw)
        return int(cursor_and_keys[0]), [str(key) for key in cursor_and_keys[1]]


def decode_entry(item: object) -> StreamEntry | None:
    """将原始流条目解码为结构化归档条目。Args: item。"""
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
    """解析条目载荷中的数据行列表。Args: body。"""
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
    return tuple(
        cast("Mapping[str, Any]", row) for row in rows if isinstance(row, dict)
    )
