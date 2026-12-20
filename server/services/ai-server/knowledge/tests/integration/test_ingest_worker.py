"""验证摄取消费者在不同执行结果下的确认、重试与期次隔离契约。"""

import asyncio
import uuid
from collections.abc import Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import pytest
from integration.embedding_support import CertifiedTestEmbedder

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services import ingest_queue
from knowledge_server.apps.knowledge.services.indexing import build_indexes
from knowledge_server.apps.knowledge.services.ingest_pipeline import IngestDeps
from knowledge_server.apps.knowledge.services.ingest_worker import (
    ConsumerOptions,
    IngestConsumer,
)
from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.sources import (
    UPLOAD_KIND,
    SourceUnavailable,
)
from lib.stream import StreamEntry, StreamGroup

pytestmark = pytest.mark.requires_postgres

TARGET = StreamGroup(stream="s", group="g", consumer="c")  # 测试消费组目标
BODY = b"# title\nbody\n"  # 测试文档原始内容


@dataclass(frozen=True)
class _Source:
    """按模式返回原件、缺失错误、暂时不可用错误或延时响应的测试来源。"""

    mode: str
    kind: str = UPLOAD_KIND

    def config_schema(self) -> dict[str, object]:
        """返回来源配置结构。"""
        return {}

    async def discover(
        self, config: dict[str, object], cursor: str | None
    ) -> object:
        """发现待摄取条目（测试桩未实现）。Args: config, cursor。"""
        del config, cursor
        raise NotImplementedError

    async def fetch(self, config: dict[str, object], ref: str) -> RawItem:
        """按模式返回原件或模拟异常。Args: config, ref。"""
        del config
        if self.mode == "gone":
            raise FileNotFoundError(ref)
        if self.mode == "flaky":
            raise SourceUnavailable("对象存储此刻不可达")
        if self.mode == "hangs":
            await asyncio.Future[None]()
        if self.mode == "slow":
            await asyncio.sleep(0.05)
        return RawItem(filename="a.md", media_type="", content=BODY)


@dataclass(frozen=True)
class _Embedder(CertifiedTestEmbedder):
    """按正文长度造一条宽度正好的假向量。"""

    dimensions: int
    id: str = "fake"
    model: str | None = "fake-model"
    max_input_tokens: int = 512
    can_embed: bool = True

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """为给定文本生成测试向量。Args: texts。"""
        return [
            ([float(len(one) % 7), 1.0] + [0.0] * self.dimensions)[
                : self.dimensions
            ]
            for one in texts
        ]


class _Stream:
    """记下确认了哪些条目的假流。"""

    def __init__(self) -> None:
        """初始化已确认和续期条目记录。"""
        self.acked: list[str] = []
        self.touched: list[str] = []

    async def ensure_group(self, target: StreamGroup) -> None:
        """确保消费组存在（测试桩为空操作）。Args: target。"""
        del target

    async def ack(self, target: StreamGroup, entry_id: str) -> None:
        """记录已确认消息标识。Args: target, entry_id。"""
        del target
        self.acked.append(entry_id)

    async def ack_if_owned(self, target: StreamGroup, entry_id: str) -> bool:
        """在持有消息时执行确认。Args: target, entry_id。"""
        await self.ack(target, entry_id)
        return True

    async def touch(self, target: StreamGroup, entry_id: str) -> bool:
        """记录已续期的待处理消息标识。Args: target, entry_id。"""
        del target
        self.touched.append(entry_id)
        return True


def _consumer(
    stream: _Stream,
    database: object,
    mode: str,
    dimensions: int,
    options: ConsumerOptions | None = None,
) -> IngestConsumer:
    """构造测试用摄取消费者实例。

    Args: stream, database, mode, dimensions, options。
    """
    return IngestConsumer(
        stream=stream,  # pyright: ignore[reportArgumentType]
        database=database,  # pyright: ignore[reportArgumentType]
        deps=IngestDeps(
            sources=(
                _Source(mode=mode),
            ),  # pyright: ignore[reportArgumentType]
            embedder=_Embedder(  # pyright: ignore[reportArgumentType]
                dimensions=dimensions
            ),
            indexes=build_indexes(dimensions),
            pool=ThreadPoolExecutor(max_workers=1),
            store=None,
            parse_timeout_s=30.0,
        ),
        options=options or ConsumerOptions(target=TARGET),
    )


def _entry(fields: Mapping[str, str]) -> StreamEntry:
    """构造带固定标识的测试流条目。Args: fields。"""
    return StreamEntry(entry_id="1-0", fields=fields)


async def _document(db_sessions: object) -> uuid.UUID:
    """创建测试知识库、来源与文档。Args: db_sessions。"""
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base = await crud.knowledge_base.insert_base(
            session,
            crud.knowledge_base.BaseWrite(
                name="库",
                description="",
                owner_id="t",
                embedding_model=None,
                dimensions=None,
                retrieval_strategy="hybrid",
            ),
        )
        source = await crud.source.insert_source(
            session, base.id, UPLOAD_KIND, "上传", {}
        )
        document_id = uuid.uuid4()
        await crud.document.insert_document(
            session,
            crud.document.DocumentWrite(
                document_id=document_id,
                base_id=base.id,
                source_id=source.id,
                external_ref="a.md",
                title="a.md",
                media_type="",
                object_key="k",
                byte_size=len(BODY),
                content_hash="b" * 64,
            ),
        )
    return document_id


async def _status(db_sessions: object, document_id: uuid.UUID) -> str:
    """读取文档当前摄取状态。Args: db_sessions, document_id。"""
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        row = await crud.document.get_document(session, document_id)
        return "" if row is None else row.status


class _Database:
    """将测试会话工厂适配为最小数据库接口。"""

    def __init__(self, sessions: object) -> None:
        """保存会话工厂。Args: sessions。"""
        self._sessions = sessions

    def session(self) -> object:
        """打开并返回异步数据库会话。"""
        return self._sessions()  # pyright: ignore[reportCallIssue]


async def test_a_finished_document_is_acked(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证摄取完成后的文档消息会被确认且状态为就绪。

    Args: db_sessions, db_dimensions。
    """
    document_id = await _document(db_sessions)
    stream = _Stream()
    consumer = _consumer(
        stream,
        _Database(db_sessions),
        "ok",
        db_dimensions,
    )
    await consumer._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), None
            ).to_fields()
        )
    )
    assert stream.acked == ["1-0"]
    assert await _status(db_sessions, document_id) == "ready"


async def test_a_hopeless_document_is_failed_then_acked(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证不可恢复的摄取失败会将文档标为失败并确认消息。

    Args: db_sessions, db_dimensions。
    """
    document_id = await _document(db_sessions)
    stream = _Stream()
    consumer = _consumer(
        stream,
        _Database(db_sessions),
        "gone",
        db_dimensions,
    )
    await consumer._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), None
            ).to_fields()
        )
    )
    assert stream.acked == ["1-0"]
    assert await _status(db_sessions, document_id) == "failed"


async def test_a_flaky_upstream_is_left_unacked(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证上游暂时不可用时不确认消息并保留重试状态。

    Args: db_sessions, db_dimensions。
    """
    document_id = await _document(db_sessions)
    stream = _Stream()
    consumer = _consumer(
        stream,
        _Database(db_sessions),
        "flaky",
        db_dimensions,
    )
    await consumer._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), None
            ).to_fields()
        )
    )
    assert stream.acked == []
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        row = await crud.document.get_document(session, document_id)
        assert row is not None
        assert row.status == "pending"
        assert "稍后自动重试" in row.failure_reason
        assert await crud.document.mark_requeued(session, document_id, None)


async def test_a_running_ingest_renews_its_pending_delivery(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证执行中的摄取任务会续期其待处理消息并最终确认。

    Args: db_sessions, db_dimensions。
    """
    document_id = await _document(db_sessions)
    stream = _Stream()
    consumer = _consumer(
        stream,
        _Database(db_sessions),
        "slow",
        db_dimensions,
        ConsumerOptions(target=TARGET, claim_idle_ms=30),
    )

    await consumer._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), None
            ).to_fields()
        )
    )

    assert stream.touched
    assert stream.acked == ["1-0"]


async def test_lost_pending_ownership_stops_without_acking(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证失去消息所有权后停止执行且不确认消息。

    Args: db_sessions, db_dimensions。
    """

    class _Lost(_Stream):
        """模拟续期失败的测试流。"""

        async def touch(self, target: StreamGroup, entry_id: str) -> bool:
            """返回续期失败。Args: target, entry_id。"""
            del target, entry_id
            return False

    document_id = await _document(db_sessions)
    stream = _Lost()
    consumer = _consumer(
        stream,
        _Database(db_sessions),
        "slow",
        db_dimensions,
        ConsumerOptions(target=TARGET, claim_idle_ms=30),
    )

    await consumer._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), None
            ).to_fields()
        )
    )

    assert stream.acked == []
    assert await _status(db_sessions, document_id) == "pending"


async def test_ownership_lost_at_completion_does_not_ack_the_new_owner(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证完成时若失去所有权则不会确认新持有者的消息。

    Args: db_sessions, db_dimensions。
    """

    class _AckLost(_Stream):
        """模拟所有权已丢失的确认操作。"""

        async def ack_if_owned(
            self, target: StreamGroup, entry_id: str
        ) -> bool:
            """返回未持有所有权。Args: target, entry_id。"""
            del target, entry_id
            return False

    document_id = await _document(db_sessions)
    stream = _AckLost()
    consumer = _consumer(stream, _Database(db_sessions), "ok", db_dimensions)

    await consumer._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), None
            ).to_fields()
        )
    )

    assert stream.acked == []
    assert await _status(db_sessions, document_id) == "ready"


async def test_an_ingest_over_its_total_budget_is_failed_and_acked(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证超过总预算的摄取任务会被标记失败并确认消息。

    Args: db_sessions, db_dimensions。
    """
    document_id = await _document(db_sessions)
    stream = _Stream()
    consumer = _consumer(
        stream,
        _Database(db_sessions),
        "hangs",
        db_dimensions,
        ConsumerOptions(target=TARGET, timeout_s=1.0),
    )

    await consumer._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), None
            ).to_fields()
        )
    )

    assert stream.acked == ["1-0"]
    assert await _status(db_sessions, document_id) == "failed"


async def test_an_unreadable_message_is_dropped(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证无法解析的消息会被确认丢弃。Args: db_sessions, db_dimensions。"""
    stream = _Stream()
    consumer = _consumer(
        stream,
        _Database(db_sessions),
        "ok",
        db_dimensions,
    )
    await consumer._handle(_entry({"envelope_version": "0"}))
    assert stream.acked == ["1-0"]


class _Loop(_Stream):
    """跑一轮就让消费者停下来的假流。"""

    def __init__(self, entries: list[StreamEntry]) -> None:
        """初始化待返回的流条目及调用计数。Args: entries。"""
        super().__init__()
        self._entries = entries
        self.claimed = 0
        self.read = 0

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """记录陈旧消息认领次数并返回空列表。

        Args: target, min_idle_ms, count。
        """
        del target, min_idle_ms, count
        self.claimed += 1
        return []

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """异步等待后按轮次返回待消费消息。Args: target, count, block_ms。"""
        del target, count
        await asyncio.sleep(block_ms / 1000 / 100)
        self.read += 1
        return self._entries if self.read == 1 else []


async def test_the_loop_claims_stale_before_reading_new(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证消费循环在读取新消息前先认领陈旧消息。

    Args: db_sessions, db_dimensions。
    """
    document_id = await _document(db_sessions)
    stream = _Loop(
        [
            _entry(
                ingest_queue.new_message(
                    document_id, uuid.uuid4(), None
                ).to_fields()
            )
        ]
    )
    consumer = _consumer(stream, _Database(db_sessions), "ok", db_dimensions)

    async def stop_soon() -> None:
        """短暂等待后通知消费者停止。"""
        await asyncio.sleep(0.05)
        consumer.stop()

    await asyncio.gather(consumer.run(), stop_soon())
    assert stream.claimed >= 1
    assert stream.acked == ["1-0"]


async def test_drain_returns_once_the_loop_is_idle(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证空闲消费循环在排空时立即返回。Args: db_sessions, db_dimensions。"""
    consumer = _consumer(_Stream(), _Database(db_sessions), "ok", db_dimensions)
    started = asyncio.get_running_loop().time()
    await consumer.drain(5.0)
    assert asyncio.get_running_loop().time() - started < 1.0


async def test_a_failed_ack_is_not_fatal(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证消息确认失败不会中断消费处理且文档状态仍更新为就绪。

    Args: db_sessions, db_dimensions。
    """
    document_id = await _document(db_sessions)

    class _Broken(_Stream):
        """模拟确认时抛错的测试流。"""

        async def ack_if_owned(
            self, target: StreamGroup, entry_id: str
        ) -> bool:
            """模拟确认调用失败。Args: target, entry_id。"""
            del target, entry_id
            raise RuntimeError("Redis 此刻不可达")

    consumer = _consumer(_Broken(), _Database(db_sessions), "ok", db_dimensions)
    await consumer._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), None
            ).to_fields()
        )
    )
    assert await _status(db_sessions, document_id) == "ready"


async def test_a_permanent_failure_is_not_retried_after_ack_recovers(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证确认恢复后永久失败的文档不会被重新尝试。

    Args: db_sessions, db_dimensions。
    """

    class _BrokenAck(_Stream):
        """模拟确认时抛错的测试流。"""

        async def ack_if_owned(
            self, target: StreamGroup, entry_id: str
        ) -> bool:
            """模拟确认调用失败。Args: target, entry_id。"""
            del target, entry_id
            raise RuntimeError("Redis 此刻不可达")

    document_id = await _document(db_sessions)
    message = ingest_queue.new_message(document_id, uuid.uuid4(), None)
    failed = _consumer(
        _BrokenAck(), _Database(db_sessions), "gone", db_dimensions
    )
    await failed._handle(_entry(message.to_fields()))
    assert await _status(db_sessions, document_id) == "failed"

    recovered_stream = _Stream()
    recovered = _consumer(
        recovered_stream, _Database(db_sessions), "ok", db_dimensions
    )
    await recovered._handle(_entry(message.to_fields()))

    assert recovered_stream.acked == ["1-0"]
    assert await _status(db_sessions, document_id) == "failed"


async def test_an_obsolete_generation_cannot_start_after_reparse(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证旧期次消息晚到时仅确认而不覆盖新一次重排。

    Args: db_sessions, db_dimensions。
    """
    document_id = await _document(db_sessions)
    old_generation = uuid.uuid4()
    current_generation = uuid.uuid4()
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        assert (
            await crud.document.mark_requeued(
                session, document_id, old_generation
            )
            == 1
        )
        assert (
            await crud.document.mark_requeued(
                session, document_id, current_generation
            )
            == 1
        )

    old_stream = _Stream()
    old = _consumer(old_stream, _Database(db_sessions), "ok", db_dimensions)
    await old._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), old_generation
            ).to_fields()
        )
    )
    assert old_stream.acked == ["1-0"]
    assert await _status(db_sessions, document_id) == "pending"

    current = _consumer(_Stream(), _Database(db_sessions), "ok", db_dimensions)
    await current._handle(
        _entry(
            ingest_queue.new_message(
                document_id, uuid.uuid4(), current_generation
            ).to_fields()
        )
    )
    assert await _status(db_sessions, document_id) == "ready"
