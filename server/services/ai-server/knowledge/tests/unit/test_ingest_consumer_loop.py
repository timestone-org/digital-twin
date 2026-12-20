"""验证摄取消费循环的异常隔离与双通道调度契约。"""

import uuid
from collections.abc import Callable
from typing import cast

import pytest

from knowledge_server.apps.knowledge.services import (
    ingest_queue,
    ingest_worker,
)
from knowledge_server.apps.knowledge.services.ingest_pipeline import IngestDeps
from knowledge_server.apps.knowledge.services.ingest_worker import (
    ConsumerOptions,
    IngestConsumer,
    IngestStreams,
)
from lib.db import Database
from lib.stream import StreamEntry, StreamGroup, StreamLike

# 测试消费组
TARGET = StreamGroup(stream="test-ingest", group="test", consumer="one")


class _Stream:
    """按顺序提供测试消息并记录确认结果的流替身。"""

    def __init__(self, entries: list[StreamEntry]) -> None:
        """初始化消息序列与状态。

        Args: entries。
        """
        self.entries = entries
        self.acked: list[str] = []
        self.stop: Callable[[], None] = lambda: None

    async def ensure_group(self, target: StreamGroup) -> None:
        """占位初始化消费组。

        Args: target。
        """
        del target

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """占位认领过期消息。

        Args: target, min_idle_ms, count。
        """
        del target, min_idle_ms, count
        return []

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """读取下一条消息并在耗尽时停止消费。

        Args: target, count, block_ms。
        """
        del target, count, block_ms
        entry = self.entries.pop(0)
        if not self.entries:
            self.stop()
        return [entry]

    async def touch(self, target: StreamGroup, entry_id: str) -> bool:
        """占位续期消息租约。

        Args: target, entry_id。
        """
        del target, entry_id
        return True

    async def ack_if_owned(self, target: StreamGroup, entry_id: str) -> bool:
        """记录已确认的消息标识。

        Args: target, entry_id。
        """
        del target
        self.acked.append(entry_id)
        return True


class _Database:
    """提供占位会话入口的数据库替身。"""

    session = None


def _entry(entry_id: str, document_id: uuid.UUID) -> StreamEntry:
    """构造摄取流测试消息条目。

    Args: entry_id, document_id。
    """
    message = ingest_queue.new_message(document_id, uuid.uuid4(), uuid.uuid4())
    return StreamEntry(entry_id=entry_id, fields=message.to_fields())


def _consumer(stream: _Stream) -> IngestConsumer:
    """基于测试流构造摄取消费者实例。

    Args: stream。
    """
    consumer = IngestConsumer(
        stream=cast("StreamLike", stream),
        database=cast("Database", _Database()),
        deps=cast("IngestDeps", object()),
        options=ConsumerOptions(target=TARGET),
    )
    stream.stop = consumer.stop
    return consumer


class _FailingOnce:
    """仅对指定文档模拟摄取与失败记录异常的替身。"""

    def __init__(self, broken: uuid.UUID) -> None:
        """记录触发故障的文档标识。

        Args: broken。
        """
        self.broken = broken

    async def ingest(
        self,
        session: object,
        deps: object,
        document_id: uuid.UUID,
        generation: uuid.UUID | None,
    ) -> None:
        """模拟摄取过程并对故障文档抛错。

        Args: session, deps, document_id, generation。
        """
        del session, deps, generation
        if document_id == self.broken:
            raise ConnectionError("数据库连不上")

    async def mark_failed(
        self,
        session: object,
        document_id: uuid.UUID,
        reason: str,
        generation: uuid.UUID | None,
    ) -> None:
        """模拟失败记录并对故障文档抛错。

        Args: session, document_id, reason, generation。
        """
        del session, reason, generation
        if document_id == self.broken:
            raise ConnectionError("数据库连不上")


async def test_the_loop_survives_when_recording_the_failure_also_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证失败记录也异常时消费循环保持运行并保留消息待认领。

    Args: monkeypatch。
    """
    broken, healthy = uuid.uuid4(), uuid.uuid4()
    doubles = _FailingOnce(broken)
    monkeypatch.setattr(ingest_worker, "ingest", doubles.ingest)
    monkeypatch.setattr(ingest_worker, "mark_failed", doubles.mark_failed)
    stream = _Stream([_entry("1-0", broken), _entry("2-0", healthy)])

    await _consumer(stream).run()

    assert stream.acked == ["2-0"], "落不了终态的那条要留给重新认领"


async def test_the_worker_finishes_one_lane_before_parsing_the_other(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证双通道消费者完成常规通道后再处理版本通道。

    Args: monkeypatch。
    """
    regular, version = uuid.uuid4(), uuid.uuid4()
    ordinary = _Stream([_entry("1-0", regular)])
    versions = _Stream([_entry("2-0", version)])
    combined = IngestStreams(_consumer(ordinary), _consumer(versions), 20)
    ordinary.stop = lambda: None
    versions.stop = combined.stop
    parsed: list[uuid.UUID] = []

    async def ingest(
        session: object,
        deps: object,
        document: uuid.UUID,
        generation: uuid.UUID,
    ) -> None:
        """记录文档解析顺序并校验常规通道已确认。

        Args: session, deps, document, generation。
        """
        del session, deps, generation
        if document == version:
            assert ordinary.acked == ["1-0"]
        parsed.append(document)

    monkeypatch.setattr(ingest_worker, "ingest", ingest)

    await combined.run()
    await combined.drain(0.5)

    assert parsed == [regular, version]
    assert versions.acked == ["2-0"]
