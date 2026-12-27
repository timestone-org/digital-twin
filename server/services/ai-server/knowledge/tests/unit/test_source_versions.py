"""验证来源记录版本切换与失败或停滞版本重排行为。"""

from __future__ import annotations

import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, cast

import pytest

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services import source_versions
from lib.utils.timeutils import utcnow

BASE_ID = uuid.UUID("00000000-0000-7000-8000-000000000101")  # 示例知识库标识
SOURCE_ID = uuid.UUID("00000000-0000-7000-8000-000000000102")  # 示例来源标识
UPLOAD_SOURCE_ID = uuid.UUID("00000000-0000-7000-8000-000000000103")  # 上传来源
GRACE = timedelta(minutes=10)  # 待处理宽限时长


@dataclass
class _DocumentStub:
    """文档状态测试替身。"""

    id: uuid.UUID
    base_id: uuid.UUID
    source_id: uuid.UUID
    content_hash: str
    status: str
    source_revision_state: str | None
    updated_at: datetime = field(default_factory=utcnow)
    ingest_generation: uuid.UUID | None = None
    failure_reason: str = ""
    ready_at: datetime | None = None


@dataclass
class _RecordStub:
    """来源记录测试替身。"""

    source_id: uuid.UUID
    record_key: str
    current_document_id: uuid.UUID | None = None
    pending_document_id: uuid.UUID | None = None


class _FakeSession:
    """记录刷新与同步次数的会话替身。"""

    def __init__(self) -> None:
        """初始化会话调用记录。"""
        self.flushed = 0
        self.refreshed: list[object] = []

    async def flush(self) -> None:
        """累加刷新计数。"""
        self.flushed += 1

    async def refresh(self, instance: object) -> None:
        """记录被刷新对象。Args: instance。"""
        self.refreshed.append(instance)


def _item(record_key: str, content_hash: str) -> source_versions.SourceItem:
    """构造测试用来源条目。Args: record_key, content_hash。"""
    return source_versions.SourceItem(
        record_key=record_key,
        write=crud.document.DocumentWrite(
            document_id=uuid.uuid4(),
            base_id=BASE_ID,
            source_id=SOURCE_ID,
            external_ref="knowledge/doc.md",
            title="doc.md",
            media_type="text/markdown",
            object_key="knowledge/doc.md",
            byte_size=12,
            content_hash=content_hash,
        ),
    )


def _patch_records(
    monkeypatch: pytest.MonkeyPatch,
    record: _RecordStub,
    documents: dict[str, _DocumentStub],
    requeued: list[tuple[uuid.UUID, uuid.UUID | None]],
) -> None:
    """替换记录持久化依赖。Args: monkeypatch, record, documents, requeued。"""

    async def _claim(
        _session: Any, _source: uuid.UUID, _record_key: str
    ) -> _RecordStub:
        """返回预置来源记录。Args: _session, _source, _record_key。"""
        return record

    async def _by_hash(
        _session: Any, _base: uuid.UUID, digest: str
    ) -> _DocumentStub | None:
        """按内容摘要查找文档替身。Args: _session, _base, digest。"""
        return documents.get(digest)

    async def _lock(_session: Any, _ids: Any) -> bool:
        """模拟加锁成功。Args: _session, _ids。"""
        return True

    async def _refresh(_session: Any, _ids: Any) -> None:
        """模拟刷新可见状态。Args: _session, _ids。"""
        return None  # noqa: RET501

    async def _publish(
        _session: Any, _base: uuid.UUID, _doc_id: uuid.UUID
    ) -> bool:
        """模拟发布就绪版本。Args: _session, _base, _doc_id。"""
        return True

    async def _mark_requeued(
        _session: Any,
        doc_id: uuid.UUID,
        generation: uuid.UUID | None,
        *,
        is_locked: bool = False,
    ) -> int:
        """记录并重置待重排文档状态。

        Args: _session, doc_id, generation, is_locked。
        """
        assert is_locked is True
        requeued.append((doc_id, generation))
        for doc in documents.values():
            if doc.id == doc_id:
                doc.status = "pending"
                doc.failure_reason = ""
                doc.ready_at = None
                doc.ingest_generation = generation
                doc.updated_at = utcnow()
        return 1

    monkeypatch.setattr(source_versions.records, "claim", _claim)
    monkeypatch.setattr(source_versions.records, "by_hash", _by_hash)
    monkeypatch.setattr(source_versions.records, "lock_documents", _lock)
    monkeypatch.setattr(source_versions.records, "refresh_visibility", _refresh)
    monkeypatch.setattr(source_versions.records, "publish_ready", _publish)
    monkeypatch.setattr(
        source_versions.crud.document, "mark_requeued", _mark_requeued
    )


async def test_revert_to_historical_failed_document_requeues_candidate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证回退历史失败版本时保留当前版本并重排候选。Args: monkeypatch。"""
    failed_doc = _DocumentStub(
        id=uuid.uuid4(),
        base_id=BASE_ID,
        source_id=SOURCE_ID,
        content_hash="a" * 64,
        status="failed",
        source_revision_state="historical",
        failure_reason="上游超时",
    )
    current_doc = _DocumentStub(
        id=uuid.uuid4(),
        base_id=BASE_ID,
        source_id=SOURCE_ID,
        content_hash="b" * 64,
        status="ready",
        source_revision_state="current",
    )
    record = _RecordStub(
        source_id=SOURCE_ID,
        record_key="row-1",
        current_document_id=current_doc.id,
        pending_document_id=None,
    )
    requeued: list[tuple[uuid.UUID, uuid.UUID | None]] = []
    _patch_records(
        monkeypatch,
        record,
        {failed_doc.content_hash: failed_doc},
        requeued,
    )

    session = _FakeSession()
    result = await source_versions.observe(
        cast("Any", session), _item("row-1", failed_doc.content_hash), GRACE
    )

    assert result.is_changed is True
    assert result.queued is failed_doc
    assert record.current_document_id == current_doc.id
    assert record.pending_document_id == failed_doc.id
    assert failed_doc.status == "pending"
    assert failed_doc.failure_reason == ""
    assert failed_doc.ingest_generation is not None
    assert session.flushed == 1


async def test_new_record_matching_failed_platform_doc_requeues_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证新记录命中失败平台文档时将其重排入队。Args: monkeypatch。"""
    failed_doc = _DocumentStub(
        id=uuid.uuid4(),
        base_id=BASE_ID,
        source_id=SOURCE_ID,
        content_hash="c" * 64,
        status="failed",
        source_revision_state="current",
        failure_reason="解析失败",
    )
    record = _RecordStub(source_id=SOURCE_ID, record_key="row-2")
    requeued: list[tuple[uuid.UUID, uuid.UUID | None]] = []
    _patch_records(
        monkeypatch,
        record,
        {failed_doc.content_hash: failed_doc},
        requeued,
    )

    result = await source_versions.observe(
        cast("Any", _FakeSession()),
        _item("row-2", failed_doc.content_hash),
        GRACE,
    )

    assert result.is_changed is False
    assert result.queued is failed_doc
    assert record.current_document_id == failed_doc.id
    assert record.pending_document_id is None
    assert failed_doc.status == "pending"
    assert failed_doc.ingest_generation is not None


async def test_record_matching_failed_manual_upload_requeues_repeatedly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证命中失败上传文档时可重复重排且保持可见态。Args: monkeypatch。"""
    upload_doc = _DocumentStub(
        id=uuid.uuid4(),
        base_id=BASE_ID,
        source_id=UPLOAD_SOURCE_ID,
        content_hash="d" * 64,
        status="failed",
        source_revision_state=None,
        failure_reason="嵌入失败",
    )
    record = _RecordStub(source_id=SOURCE_ID, record_key="row-3")
    requeued: list[tuple[uuid.UUID, uuid.UUID | None]] = []
    _patch_records(
        monkeypatch,
        record,
        {upload_doc.content_hash: upload_doc},
        requeued,
    )

    first = await source_versions.observe(
        cast("Any", _FakeSession()),
        _item("row-3", upload_doc.content_hash),
        GRACE,
    )
    assert first.queued is upload_doc
    assert upload_doc.source_revision_state is None
    assert upload_doc.status == "pending"
    assert record.current_document_id == upload_doc.id

    upload_doc.status = "failed"
    upload_doc.failure_reason = "再次失败"
    second = await source_versions.observe(
        cast("Any", _FakeSession()),
        _item("row-3", upload_doc.content_hash),
        GRACE,
    )
    assert second.is_changed is False
    assert second.queued is upload_doc
    assert upload_doc.source_revision_state is None
    assert upload_doc.status == "pending"
    assert len(requeued) == 1


async def test_fresh_pending_legacy_doc_is_not_requeued_prematurely(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未超时待处理文档仅在宽限期后重排。Args: monkeypatch。"""
    fresh_doc = _DocumentStub(
        id=uuid.uuid4(),
        base_id=BASE_ID,
        source_id=SOURCE_ID,
        content_hash="e" * 64,
        status="pending",
        source_revision_state=None,
        updated_at=utcnow(),
    )
    record = _RecordStub(source_id=SOURCE_ID, record_key="row-4")
    requeued: list[tuple[uuid.UUID, uuid.UUID | None]] = []
    _patch_records(
        monkeypatch,
        record,
        {fresh_doc.content_hash: fresh_doc},
        requeued,
    )

    first = await source_versions.observe(
        cast("Any", _FakeSession()),
        _item("row-4", fresh_doc.content_hash),
        GRACE,
    )
    assert first.queued is None
    assert fresh_doc.source_revision_state == "current"

    fresh_doc.updated_at = utcnow() - GRACE - timedelta(seconds=5)
    second = await source_versions.observe(
        cast("Any", _FakeSession()),
        _item("row-4", fresh_doc.content_hash),
        GRACE,
    )
    assert second.queued is fresh_doc
    assert len(requeued) == 1


async def test_stored_returns_inserted_document_without_read_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证新登记来源文档直接复用插入返回值而不回查文档表。

    Args: monkeypatch。
    """
    item = _item("row-new", "f" * 64)
    created = _DocumentStub(
        id=item.write.document_id,
        base_id=BASE_ID,
        source_id=SOURCE_ID,
        content_hash=item.write.content_hash,
        status="pending",
        source_revision_state="pending",
    )

    class _NestedSession(_FakeSession):
        """支持嵌套事务上下文的模拟会话。"""

        def begin_nested(self) -> Any:
            """返回无副作用的异步嵌套事务管理器。"""

            @asynccontextmanager
            async def _tx() -> Any:
                """进入并退出模拟嵌套事务。"""
                yield

            return _tx()

    async def _no_existing(*_args: object) -> _DocumentStub | None:
        """模拟摘要未命中既有文档。Args: _args。"""
        return None

    async def _insert(
        _session: object, _write: crud.document.DocumentWrite
    ) -> _DocumentStub:
        """返回刚写入的文档替身。Args: _session, _write。"""
        return created

    async def _forbid_get(*_args: object) -> None:
        """断言不回查文档表。Args: _args。"""
        raise AssertionError("不应回查 get_document")

    monkeypatch.setattr(source_versions.records, "by_hash", _no_existing)
    monkeypatch.setattr(
        source_versions.crud.document, "insert_document", _insert
    )
    monkeypatch.setattr(
        source_versions.crud.document, "get_document", _forbid_get
    )

    row, is_new = await source_versions._stored(
        cast("Any", _NestedSession()), item.write
    )
    assert row is created
    assert is_new is True
