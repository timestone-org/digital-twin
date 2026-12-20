"""验证 Redis Stream 消费组续期、接管、确认与删除的所有权契约。"""

import asyncio
import uuid

import pytest

from lib.stream import RedisStream, StreamGroup


async def test_touch_never_takes_ownership_back(redis_url: str) -> None:
    """验证消息被接管后旧消费者不能通过续期或确认抢回所有权。

    Args: redis_url。
    """
    stream_name = f"lib-test:stream:{uuid.uuid4()}"
    first = StreamGroup(stream_name, "workers", "first")
    second = StreamGroup(stream_name, "workers", "second")
    stream = RedisStream(url=redis_url, timeout_s=2.0)
    try:
        await stream.ensure_group(first)
        entry_id = await stream.publish(stream_name, {"kind": "probe"})
        received = await stream.read_group(first, count=1, block_ms=10)
        assert [one.entry_id for one in received] == [entry_id]
        assert await stream.touch(first, entry_id) is True

        claimed = await stream.claim_stale(second, min_idle_ms=0, count=1)
        assert [one.entry_id for one in claimed] == [entry_id]
        assert await stream.touch(first, entry_id) is False
        assert await stream.touch(second, entry_id) is True
        assert await stream.ack_if_owned(first, entry_id) is False
        assert await stream.ack_if_owned(second, entry_id) is True
    finally:
        await stream._client.delete(stream_name)
        await stream.close()


async def test_claim_scan_reaches_stale_entries_behind_a_live_prefix(
    redis_url: str,
) -> None:
    """验证接管扫描游标会跨过活跃前缀触达后续超时条目。

    Args: redis_url。
    """
    stream_name = f"lib-test:stream:{uuid.uuid4()}"
    first = StreamGroup(stream_name, "workers", "first")
    second = StreamGroup(stream_name, "workers", "second")
    stream = RedisStream(url=redis_url, timeout_s=2.0)
    try:
        await stream.ensure_group(first)
        ids = [
            await stream.publish(stream_name, {"position": str(position)})
            for position in range(11)
        ]
        received = await stream.read_group(first, count=11, block_ms=10)
        assert [one.entry_id for one in received] == ids
        await asyncio.sleep(0.15)
        for entry_id in ids[:10]:
            assert await stream.touch(first, entry_id) is True

        first_page = await stream.claim_stale(second, min_idle_ms=100, count=1)
        second_page = await stream.claim_stale(second, min_idle_ms=100, count=1)

        assert first_page == []
        assert [one.entry_id for one in second_page] == [ids[10]]
    finally:
        await stream._client.delete(stream_name)
        await stream.close()


async def _one_delivered(stream: RedisStream, target: StreamGroup) -> str:
    """向目标流发布并消费投递单条测试消息并返回条目标识。

    Args: stream, target。
    """
    await stream.ensure_group(target)
    entry_id = await stream.publish(target.stream, {"kind": "job"})
    await stream.read_group(target, count=1, block_ms=10)
    return entry_id


async def test_ack_leaves_the_entry_in_the_stream_by_default(
    redis_url: str,
) -> None:
    """验证默认配置下确认消息会保留流中的原始条目。

    Args: redis_url。
    """
    target = StreamGroup(f"lib-test:stream:{uuid.uuid4()}", "workers", "w")
    stream = RedisStream(url=redis_url, timeout_s=2.0)
    try:
        entry_id = await _one_delivered(stream, target)
        await stream.ack(target, entry_id)
        assert await stream._client.xlen(target.stream) == 1
    finally:
        await stream._client.delete(target.stream)
        await stream.close()


async def test_deleting_on_ack_keeps_a_job_stream_from_growing(
    redis_url: str,
) -> None:
    """验证开启确认即删后已确认的条目会从流中移除。

    Args: redis_url。
    """
    target = StreamGroup(f"lib-test:stream:{uuid.uuid4()}", "workers", "w")
    stream = RedisStream(
        url=redis_url, timeout_s=2.0, should_delete_on_ack=True
    )
    try:
        entry_id = await _one_delivered(stream, target)
        await stream.ack(target, entry_id)
        assert await stream._client.xlen(target.stream) == 0

        owned = await _one_delivered(stream, target)
        assert await stream.ack_if_owned(target, owned) is True
        assert await stream._client.xlen(target.stream) == 0
    finally:
        await stream._client.delete(target.stream)
        await stream.close()


async def test_deleting_on_ack_never_removes_an_entry_it_does_not_own(
    redis_url: str,
) -> None:
    """验证开启确认即删时非持有者不能删除已被接管的条目。

    Args: redis_url。
    """
    first = StreamGroup(f"lib-test:stream:{uuid.uuid4()}", "workers", "a")
    second = StreamGroup(first.stream, "workers", "b")
    stream = RedisStream(
        url=redis_url, timeout_s=2.0, should_delete_on_ack=True
    )
    try:
        entry_id = await _one_delivered(stream, first)
        await stream.claim_stale(second, min_idle_ms=0, count=1)
        assert await stream.ack_if_owned(first, entry_id) is False
        assert await stream._client.xlen(first.stream) == 1
    finally:
        await stream._client.delete(first.stream)
        await stream.close()


@pytest.mark.parametrize("use_ownership_check", [False, True])
async def test_ack_preserves_messages_for_another_consumer_group(
    redis_url: str, use_ownership_check: bool
) -> None:
    """验证一个消费组确认删除消息时不影响其他消费组读取。

    Args: redis_url, use_ownership_check。
    """
    primary = StreamGroup(f"lib-test:stream:{uuid.uuid4()}", "workers", "a")
    other = StreamGroup(primary.stream, "other-workers", "b")
    stream = RedisStream(
        url=redis_url, timeout_s=2.0, should_delete_on_ack=True
    )
    try:
        await stream.ensure_group(other)
        entry_id = await _one_delivered(stream, primary)
        if use_ownership_check:
            assert await stream.ack_if_owned(primary, entry_id)
        else:
            await stream.ack(primary, entry_id)

        assert (
            await stream._client.xpending_range(
                primary.stream, primary.group, entry_id, entry_id, 1
            )
            == []
        )
        received = await stream.read_group(other, count=1, block_ms=10)
        assert [one.entry_id for one in received] == [entry_id]
    finally:
        await stream._client.delete(primary.stream)
        await stream.close()
