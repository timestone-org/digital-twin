"""验证归档流在 Redis 上的追加、按序读取、删除、容量裁剪与异常条目跳过契约。"""

import json
from collections.abc import AsyncIterator
from typing import Any
from uuid import uuid4

import pytest
from redis.asyncio import Redis

from collector_server.apps.collect.archive.writer import (
    ENTRIES_PER_READ,
    ArchiveWriter,
    WriterOptions,
)
from collector_server.stream import (
    ROWS_FIELD,
    RedisArchiveStream,
    stream_key,
)
from collectwire import TRACEPARENT_KEY

TS_MS = 1_767_323_045_000  # 测试基准时间戳（毫秒）
MAXLEN = 1000  # 默认归档流最大长度
TRIM_TARGET = 5  # 裁剪目标上限
TRIM_WRITES = 200  # 触发裁剪的写入次数


def rows(count: int) -> list[dict[str, object]]:
    """造 count 行载荷。

    Args: count。
    """
    return [
        {
            "point_code": f"point_{index}",
            "value": float(index),
            "ts_ms": TS_MS + index,
            "quality": "good",
        }
        for index in range(count)
    ]


@pytest.fixture
async def stream(redis_url: str) -> AsyncIterator[RedisArchiveStream]:
    """提供连接测试 Redis 的归档流实例。

    Args: redis_url。
    """
    opened = RedisArchiveStream(url=redis_url)
    yield opened
    await opened.close()


@pytest.fixture
async def client(redis_url: str) -> AsyncIterator[Any]:
    """提供用于旁路核对流内容的原生 Redis 客户端。

    Args: redis_url。
    """
    opened = Redis.from_url(redis_url, decode_responses=True, socket_timeout=2)
    yield opened
    await opened.aclose()


async def test_a_batch_lands_as_one_entry_on_the_source_stream(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证单次批量追加会作为一条归档流条目写入。

    Args: stream, client。
    """
    source_id = uuid4()
    try:
        await stream.append(source_id, rows(3), maxlen=MAXLEN)
        assert await client.xlen(stream_key(source_id)) == 1
    finally:
        await client.delete(stream_key(source_id))


async def test_the_entry_carries_the_trace_across_the_hop(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证写入归档流的条目会保留链路追踪上下文键。

    Args: stream, client。
    """
    source_id = uuid4()
    try:
        await stream.append(source_id, rows(1), maxlen=MAXLEN)
        entries = await client.xrange(stream_key(source_id))
        assert TRACEPARENT_KEY in entries[0][1]
    finally:
        await client.delete(stream_key(source_id))


async def test_the_rows_survive_the_round_trip(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证归档行经过写入与读取往返后内容保持一致。

    Args: stream, client。
    """
    source_id = uuid4()
    try:
        await stream.append(source_id, rows(2), maxlen=MAXLEN)
        read = await stream.read(stream_key(source_id), count=10)
        assert [row["point_code"] for row in read[0].rows] == [
            "point_0",
            "point_1",
        ]
    finally:
        await client.delete(stream_key(source_id))


async def test_reading_starts_from_the_oldest_entry(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证读取归档流时从最早写入的条目开始返回。

    Args: stream, client。
    """
    source_id = uuid4()
    try:
        await stream.append(source_id, [rows(1)[0]], maxlen=MAXLEN)
        await stream.append(source_id, [{"point_code": "later"}], maxlen=MAXLEN)
        read = await stream.read(stream_key(source_id), count=1)
        assert read[0].rows[0]["point_code"] == "point_0"
    finally:
        await client.delete(stream_key(source_id))


async def test_deleting_an_entry_leaves_the_untouched_ones(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证删除指定条目不会影响流中其余条目。

    Args: stream, client。
    """
    source_id = uuid4()
    key = stream_key(source_id)
    try:
        await stream.append(source_id, rows(1), maxlen=MAXLEN)
        await stream.append(source_id, [{"point_code": "later"}], maxlen=MAXLEN)
        first = await stream.read(key, count=1)
        await stream.delete(key, [first[0].entry_id])
        remaining = await stream.read(key, count=10)
        assert [entry.rows[0]["point_code"] for entry in remaining] == ["later"]
    finally:
        await client.delete(key)


async def test_the_stream_length_comes_back_with_every_append(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证每次追加都会返回归档流的当前长度。

    Args: stream, client。
    """
    source_id = uuid4()
    try:
        await stream.append(source_id, rows(1), maxlen=MAXLEN)
        assert await stream.append(source_id, rows(1), maxlen=MAXLEN) == 2
    finally:
        await client.delete(stream_key(source_id))


async def test_the_bound_keeps_a_stalled_stream_from_growing_forever(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证长度上限会裁剪长期积压的归档流以限制增长。

    Args: stream, client。
    """
    source_id = uuid4()
    try:
        for _ in range(TRIM_WRITES):
            await stream.append(source_id, rows(1), maxlen=TRIM_TARGET)
        assert await client.xlen(stream_key(source_id)) < TRIM_WRITES
    finally:
        await client.delete(stream_key(source_id))


async def test_scanning_finds_the_streams_that_still_hold_rows(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证键扫描能够发现仍存有待处理数据的归档流。

    Args: stream, client。
    """
    source_id = uuid4()
    try:
        await stream.append(source_id, rows(1), maxlen=MAXLEN)
        assert stream_key(source_id) in await stream.keys()
    finally:
        await client.delete(stream_key(source_id))


async def test_an_entry_that_is_not_json_is_skipped_not_fatal(
    stream: RedisArchiveStream, client: Any
) -> None:
    """验证遇到非法 JSON 条目时会安全跳过而不中断读取。

    Args: stream, client。
    """
    source_id = uuid4()
    key = stream_key(source_id)
    try:
        await client.xadd(key, {ROWS_FIELD: "not-json"})
        await stream.append(source_id, rows(1), maxlen=MAXLEN)
        read = await stream.read(key, count=10)
        assert [len(entry.rows) for entry in read] == [0, 1]
    finally:
        await client.delete(key)


async def test_deleting_nothing_is_not_a_round_trip(
    stream: RedisArchiveStream,
) -> None:
    """验证删除空条目列表时直接返回零。

    Args: stream。
    """
    assert await stream.delete(stream_key(uuid4()), []) == 0


async def test_a_batch_of_malformed_entries_cannot_block_a_source_stream(
    stream: RedisArchiveStream, client: Any, history_store: Any
) -> None:
    """验证连续异常条目不会阻塞后续正常归档数据的消费与清理。

    Args: stream, client, history_store。
    """
    source_id = uuid4()
    key = stream_key(source_id)
    try:
        for _ in range(ENTRIES_PER_READ):
            await client.xadd(key, {"invented_later": json.dumps([])})
        await stream.append(source_id, rows(1), maxlen=MAXLEN)
        writer = ArchiveWriter(
            stream=stream,
            store=history_store,
            options=WriterOptions(flush_interval_ms=5000),
        )
        assert await writer.flush_once() == 1
        assert [row["point_code"] for row in history_store.rows] == ["point_0"]
        assert await client.xlen(key) == 0
    finally:
        await client.delete(key)
