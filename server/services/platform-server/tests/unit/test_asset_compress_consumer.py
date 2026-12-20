"""验证模型压缩消费循环的确认、取消与滞留认领契约。"""

import asyncio
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import pytest

from lib.stream import StreamEntry, StreamGroup
from platform_server.apps.assets import variants
from platform_server.apps.assets.services import compress_worker
from platform_server.apps.assets.services.compress_queue import new_message

ASSET_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000001")  # 测试素材 ID
TARGET = StreamGroup(stream="s", group="g", consumer="c")  # 测试消费组


@dataclass
class FakeStream:
    """按批回放消息并记录确认与认领行为的流替身。"""

    batches: list[list[StreamEntry]] = field(
        default_factory=list[list[StreamEntry]]
    )
    acked: list[str] = field(default_factory=list[str])
    groups: list[str] = field(default_factory=list[str])
    on_empty: Callable[[], None] | None = None
    stale: list[StreamEntry] = field(default_factory=list[StreamEntry])
    claim_idles: list[int] = field(default_factory=list[int])

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """返回模拟流标识。Args: stream, fields。"""
        del fields
        return stream

    async def ensure_group(self, target: StreamGroup) -> None:
        """记录消费组名称。Args: target。"""
        self.groups.append(target.group)

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """读取下一批模拟消息。Args: target, count, block_ms。"""
        del target, count, block_ms
        if self.batches:
            return self.batches.pop(0)
        if self.on_empty is not None:
            self.on_empty()
        return []

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """记录认领阈值并返回滞留消息。Args: target, min_idle_ms, count。"""
        del target, count
        self.claim_idles.append(min_idle_ms)
        claimed, self.stale = self.stale, []
        return claimed

    async def ack(self, target: StreamGroup, entry_id: str) -> None:
        """记录被确认的消息 ID。Args: target, entry_id。"""
        del target
        self.acked.append(entry_id)


@dataclass
class SpyCompressor:
    """记录被压缩素材并可模拟异常的压缩器替身。"""

    seen: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    is_broken: bool = False

    async def compress(self, asset_id: uuid.UUID) -> None:
        """记录素材 ID 并按需抛出异常。Args: asset_id。"""
        self.seen.append(asset_id)
        if self.is_broken:
            raise RuntimeError("压缩炸了")


def consumer(
    stream: FakeStream, compressor: SpyCompressor
) -> compress_worker.CompressConsumer:
    """构造使用替身依赖的压缩消费者。Args: stream, compressor。"""
    return compress_worker.CompressConsumer(
        stream=cast(Any, stream),
        compressor=cast(Any, compressor),
        options=compress_worker.CompressOptions(
            target=TARGET, script=Path("/nope.mjs"), node="node", block_ms=1
        ),
    )


def entry(entry_id: str, asset_id: uuid.UUID = ASSET_ID) -> StreamEntry:
    """构造压缩任务消息条目。Args: entry_id, asset_id。"""
    return StreamEntry(
        entry_id=entry_id, fields=new_message(asset_id).to_fields()
    )


async def run_once(
    stream: FakeStream, spy: SpyCompressor
) -> compress_worker.CompressConsumer:
    """运行消费循环直至待处理批次清空。Args: stream, spy。"""
    loop = consumer(stream, spy)
    stream.on_empty = loop.stop
    await asyncio.wait_for(loop.run(), timeout=5)
    return loop


async def test_a_message_is_handled_then_acked() -> None:
    """验证消息处理完成后被确认。"""
    stream = FakeStream(batches=[[entry("1-1")]])
    spy = SpyCompressor()

    await run_once(stream, spy)

    assert spy.seen == [ASSET_ID]
    assert stream.acked == ["1-1"]


async def test_an_unreadable_message_is_dropped_not_retried() -> None:
    """验证无法解析的消息直接确认丢弃而不执行压缩。"""
    stream = FakeStream(
        batches=[[StreamEntry(entry_id="9-9", fields={"junk": "1"})]]
    )
    spy = SpyCompressor()

    await run_once(stream, spy)

    assert spy.seen == []
    assert stream.acked == ["9-9"]


async def test_a_failing_job_is_still_acked() -> None:
    """验证执行失败的任务仍会被确认。"""
    stream = FakeStream(batches=[[entry("2-2")]])
    spy = SpyCompressor(is_broken=True)

    await run_once(stream, spy)

    assert stream.acked == ["2-2"]


async def test_an_entry_left_by_a_dead_consumer_is_picked_up() -> None:
    """验证滞留消息会被认领处理并确认。"""
    stream = FakeStream(stale=[entry("3-3")])
    spy = SpyCompressor()

    await run_once(stream, spy)

    assert spy.seen == [ASSET_ID]
    assert stream.acked == ["3-3"]


async def test_a_running_job_is_never_claimed_away() -> None:
    """验证认领阈值大于全档位最长压缩耗时。"""
    stream = FakeStream()

    await run_once(stream, SpyCompressor())

    longest_job_ms = (
        len(variants.derived()) * compress_worker.COMPRESS_TIMEOUT_S * 1000
    )
    assert min(stream.claim_idles) > longest_job_ms


async def test_a_cancelled_job_stays_unacked() -> None:
    """验证被取消的任务保持未确认状态。"""
    started = asyncio.Event()

    @dataclass
    class HungCompressor:
        """模拟阻塞等待取消的压缩器替身。"""

        async def compress(self, asset_id: uuid.UUID) -> None:
            """标记启动后持续等待。Args: asset_id。"""
            del asset_id
            started.set()
            await asyncio.Event().wait()

    stream = FakeStream(batches=[[entry("4-4")]])
    loop = consumer(stream, cast(Any, HungCompressor()))
    running = asyncio.create_task(loop.run())
    await asyncio.wait_for(started.wait(), timeout=5)

    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running

    assert stream.acked == []
    await asyncio.wait_for(loop.drain(5.0), timeout=2)


async def test_the_consumer_registers_its_group() -> None:
    """验证消费循环启动时注册消费组。"""
    stream = FakeStream()

    await run_once(stream, SpyCompressor())

    assert stream.groups == [TARGET.group]


async def test_drain_returns_once_the_loop_is_idle() -> None:
    """验证空闲时排空立即返回。"""
    loop = consumer(FakeStream(), SpyCompressor())

    started = asyncio.get_running_loop().time()
    await asyncio.wait_for(loop.drain(5.0), timeout=2)

    assert asyncio.get_running_loop().time() - started < 1.0
