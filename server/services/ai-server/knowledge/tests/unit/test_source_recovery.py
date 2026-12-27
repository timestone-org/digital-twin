"""验证孤立待处理上传文档在队列空闲时的安全恢复契约。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud import source_records
from knowledge_server.apps.knowledge.services import (
    document_service,
    source_recovery,
)
from lib.stream import StreamGroup, StreamLike
from lib.utils.timeutils import utcnow

VERSION_GROUP = StreamGroup(  # 来源版本队列消费组
    stream="knowledge:ingest:source-versions",
    group="knowledge-ingest-workers",
    consumer="worker-1",
)
REGULAR_GROUP = StreamGroup(  # 常规上传队列消费组
    stream="knowledge:ingest",
    group="knowledge-ingest-workers",
    consumer="worker-1",
)


class _IdleAwareStream:
    """支持队列空闲查询与发布记录的模拟消息流。"""

    def __init__(self, *, is_idle: bool) -> None:
        """初始化空闲状态与已发布记录容器。Args: is_idle。"""
        self.is_idle = is_idle
        self.checked_targets: list[StreamGroup] = []
        self.published: list[tuple[str, dict[str, str]]] = []

    async def is_group_idle(self, target: StreamGroup) -> bool:
        """记录目标并返回预设的消费组空闲状态。Args: target。"""
        self.checked_targets.append(target)
        return self.is_idle

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """记录发布的流名称与消息字段。Args: stream, fields。"""
        self.published.append((stream, dict(fields)))
        return "1-0"


class _FakeResult:
    """返回单条候选元组的模拟查询结果。"""

    def __init__(self, row: tuple[uuid.UUID, uuid.UUID] | None) -> None:
        """初始化待返回元组。Args: row。"""
        self._row = row

    def tuples(self) -> "_FakeResult":
        """返回自身以兼容 tuples() 链式调用。"""
        return self

    def one_or_none(self) -> tuple[uuid.UUID, uuid.UUID] | None:
        """返回预设的候选元组或空。"""
        return self._row


class _FakeSession:
    """按预设查询结果与文档对象响应的模拟异步会话。"""

    def __init__(
        self,
        *,
        source_candidate: tuple[uuid.UUID, uuid.UUID] | None,
        upload_candidate: tuple[uuid.UUID, uuid.UUID] | None,
        document: Any,
    ) -> None:
        """初始化候选元组与文档对象。

        Args: source_candidate, upload_candidate, document。
        """
        self._results = [source_candidate, upload_candidate]
        self._document = document
        self.refreshed = 0

    async def execute(self, _statement: object, _params: object) -> _FakeResult:
        """按调用顺序返回预设候选结果。Args: _statement, _params。"""
        row = self._results.pop(0) if self._results else None
        return _FakeResult(row)

    async def get(
        self, _model: object, _identity: uuid.UUID, **_kwargs: object
    ) -> Any:
        """返回预设文档记录。Args: _model, _identity, _kwargs。"""
        return self._document

    async def refresh(self, _instance: object) -> None:
        """记录对象刷新次数。Args: _instance。"""
        self.refreshed += 1


def _fake_document(
    *,
    status: str = "pending",
    age_seconds: int = 600,
    generation: uuid.UUID | None = None,
) -> Any:
    """构造用于恢复测试的上传文档对象。

    Args: status, age_seconds, generation。
    """
    now = utcnow()
    return SimpleNamespace(
        id=uuid.uuid4(),
        base_id=uuid.uuid4(),
        source_id=uuid.uuid4(),
        title="丹佛斯变频器.pdf",
        media_type="application/pdf",
        byte_size=1024,
        status=status,
        failure_reason="",
        chunk_count=0,
        object_key="knowledge/doc.pdf",
        created_at=now - timedelta(seconds=age_seconds),
        updated_at=now - timedelta(seconds=age_seconds),
        ready_at=None,
        ingest_generation=generation,
        source_revision_state=None,
    )


def _sessions_for(session: _FakeSession) -> source_recovery.Sessions:
    """将模拟会话包装为异步上下文工厂。Args: session。"""

    @asynccontextmanager
    async def factory() -> AsyncIterator[Any]:
        """产出预置的模拟异步会话。"""
        yield session

    return cast(source_recovery.Sessions, factory)


async def test_orphaned_upload_is_redispatched_when_regular_queue_is_idle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证常规队列空闲时超时孤立上传文档会被重投至常规流。

    Args: monkeypatch。
    """
    doc = _fake_document(age_seconds=600, generation=None)
    session = _FakeSession(
        source_candidate=None,
        upload_candidate=(doc.base_id, doc.id),
        document=doc,
    )
    stream = _IdleAwareStream(is_idle=True)
    requeued: list[tuple[uuid.UUID, uuid.UUID | None]] = []
    queued: list[tuple[StreamGroup, uuid.UUID, uuid.UUID | None]] = []

    async def fake_lock(_session: object, _ids: object) -> bool:
        """模拟成功加锁文档。Args: _session, _ids。"""
        return True

    async def fake_requeued(
        _session: object,
        doc_id: uuid.UUID,
        generation: uuid.UUID | None,
        *,
        is_locked: bool = False,
    ) -> int:
        """记录重入队参数并返回成功更新行数。

        Args: _session, doc_id, generation, is_locked。
        """
        assert is_locked is True
        requeued.append((doc_id, generation))
        return 1

    def fake_queue(
        _session: object,
        _stream: object,
        group: StreamGroup,
        out: Any,
        generation: uuid.UUID | None = None,
    ) -> None:
        """记录投递目标与文档标识。

        Args: _session, _stream, group, out, generation。
        """
        queued.append((group, out.id, generation))

    monkeypatch.setattr(source_records, "lock_documents", fake_lock)
    monkeypatch.setattr(crud.document, "mark_requeued", fake_requeued)
    monkeypatch.setattr(document_service, "queue_ingest", fake_queue)

    recovery = source_recovery.SourceVersionRecovery(
        _sessions_for(session),
        cast(StreamLike, stream),
        VERSION_GROUP,
        300.0,
        regular_target=REGULAR_GROUP,
        is_generation_enabled=False,
    )

    assert await recovery.run_one() is True
    assert stream.checked_targets == [REGULAR_GROUP]
    assert requeued == [(doc.id, None)]
    assert queued == [(REGULAR_GROUP, doc.id, None)]
    assert session.refreshed == 1


async def test_orphaned_upload_uses_new_generation_when_generation_enabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证启用代次写入时恢复上传文档会签发新摄取期次。

    Args: monkeypatch。
    """
    doc = _fake_document(age_seconds=600, generation=None)
    session = _FakeSession(
        source_candidate=None,
        upload_candidate=(doc.base_id, doc.id),
        document=doc,
    )
    stream = _IdleAwareStream(is_idle=True)
    requeued: list[uuid.UUID | None] = []
    queued: list[uuid.UUID | None] = []

    async def fake_lock(_session: object, _ids: object) -> bool:
        """模拟成功加锁文档。Args: _session, _ids。"""
        return True

    async def fake_requeued(
        _session: object,
        _doc_id: uuid.UUID,
        generation: uuid.UUID | None,
        *,
        is_locked: bool = False,
    ) -> int:
        """记录签发的摄取期次。

        Args: _session, _doc_id, generation, is_locked。
        """
        assert is_locked is True
        requeued.append(generation)
        return 1

    def fake_queue(
        _session: object,
        _stream: object,
        _group: StreamGroup,
        _out: Any,
        generation: uuid.UUID | None = None,
    ) -> None:
        """记录入队消息携带的摄取期次。

        Args: _session, _stream, _group, _out, generation。
        """
        queued.append(generation)

    monkeypatch.setattr(source_records, "lock_documents", fake_lock)
    monkeypatch.setattr(crud.document, "mark_requeued", fake_requeued)
    monkeypatch.setattr(document_service, "queue_ingest", fake_queue)

    recovery = source_recovery.SourceVersionRecovery(
        _sessions_for(session),
        cast(StreamLike, stream),
        VERSION_GROUP,
        300.0,
        regular_target=REGULAR_GROUP,
        is_generation_enabled=True,
    )

    assert await recovery.run_one() is True
    assert requeued[0] is not None
    assert queued == requeued


async def test_orphaned_upload_is_skipped_when_regular_queue_is_busy() -> None:
    """验证常规队列非空闲时不重投上传文档，避免并发重复解析。"""
    doc = _fake_document(age_seconds=600)
    session = _FakeSession(
        source_candidate=None,
        upload_candidate=(doc.base_id, doc.id),
        document=doc,
    )
    stream = _IdleAwareStream(is_idle=False)
    recovery = source_recovery.SourceVersionRecovery(
        _sessions_for(session),
        cast(StreamLike, stream),
        VERSION_GROUP,
        300.0,
        regular_target=REGULAR_GROUP,
    )

    assert await recovery.run_one() is False
    assert stream.checked_targets == [REGULAR_GROUP]


async def test_orphaned_upload_is_skipped_before_grace_or_without_idle_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未过宽限期或队列不支持空闲检测时不会误触发重投。

    Args: monkeypatch。
    """
    fresh = _fake_document(age_seconds=30)
    session = _FakeSession(
        source_candidate=None,
        upload_candidate=(fresh.base_id, fresh.id),
        document=fresh,
    )
    stream = _IdleAwareStream(is_idle=True)

    async def fake_lock(_session: object, _ids: object) -> bool:
        """模拟成功加锁文档。Args: _session, _ids。"""
        return True

    monkeypatch.setattr(source_records, "lock_documents", fake_lock)
    recovery = source_recovery.SourceVersionRecovery(
        _sessions_for(session),
        cast(StreamLike, stream),
        VERSION_GROUP,
        300.0,
        regular_target=REGULAR_GROUP,
    )
    assert await recovery.run_one() is False

    plain_recovery = source_recovery.SourceVersionRecovery(
        _sessions_for(
            _FakeSession(
                source_candidate=None,
                upload_candidate=(fresh.base_id, fresh.id),
                document=fresh,
            )
        ),
        cast(StreamLike, object()),
        VERSION_GROUP,
        300.0,
        regular_target=REGULAR_GROUP,
    )
    assert await plain_recovery.run_one() is False


async def test_orphaned_upload_handles_empty_contended_and_unmodified_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无候选、加锁竞争与重入队未命中时均安全返回 False。

    Args: monkeypatch。
    """
    stream = _IdleAwareStream(is_idle=True)
    empty = source_recovery.SourceVersionRecovery(
        _sessions_for(
            _FakeSession(
                source_candidate=None, upload_candidate=None, document=None
            )
        ),
        cast(StreamLike, stream),
        VERSION_GROUP,
        300.0,
        regular_target=REGULAR_GROUP,
    )
    assert await empty.run_one() is False

    doc = _fake_document(age_seconds=600)

    async def refuse_lock(_session: object, _ids: object) -> bool:
        """模拟锁竞争导致加锁失败。Args: _session, _ids。"""
        return False

    monkeypatch.setattr(source_records, "lock_documents", refuse_lock)
    contended = source_recovery.SourceVersionRecovery(
        _sessions_for(
            _FakeSession(
                source_candidate=None,
                upload_candidate=(doc.base_id, doc.id),
                document=doc,
            )
        ),
        cast(StreamLike, stream),
        VERSION_GROUP,
        300.0,
        regular_target=REGULAR_GROUP,
    )
    assert await contended.run_one() is False

    async def allow_lock(_session: object, _ids: object) -> bool:
        """模拟成功加锁文档。Args: _session, _ids。"""
        return True

    async def zero_requeue(
        _session: object,
        _doc_id: uuid.UUID,
        _generation: uuid.UUID | None,
        *,
        is_locked: bool = False,
    ) -> int:
        """模拟状态变化导致重入队更新零行。

        Args: _session, _doc_id, _generation, is_locked。
        """
        assert is_locked is True
        return 0

    monkeypatch.setattr(source_records, "lock_documents", allow_lock)
    monkeypatch.setattr(crud.document, "mark_requeued", zero_requeue)
    unmodified = source_recovery.SourceVersionRecovery(
        _sessions_for(
            _FakeSession(
                source_candidate=None,
                upload_candidate=(doc.base_id, doc.id),
                document=doc,
            )
        ),
        cast(StreamLike, stream),
        VERSION_GROUP,
        300.0,
        regular_target=REGULAR_GROUP,
    )
    assert await unmodified.run_one() is False
