"""验证文档与知识库写路径的单次加锁、插入直返与删库短路契约。"""

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud import content_lock
from knowledge_server.apps.knowledge.errors import (
    DocumentNotFound,
    KnowledgeBaseNotFound,
)
from knowledge_server.apps.knowledge.services import (
    document_service,
    library_service,
)
from lib.objectstore import ObjectStore
from lib.stream import StreamGroup, StreamLike
from lib.testing import FakeObjectStore

BASE = uuid.UUID("00000000-0000-7000-8000-000000000011")  # 测试知识库标识
DOC = uuid.UUID("00000000-0000-7000-8000-000000000012")  # 测试文档标识


async def test_insert_document_returns_flushed_row_and_locks_base(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 insert_document 返回刷新后的文档对象并推进修订号。

    Args: monkeypatch。
    """
    locked_bases: list[uuid.UUID] = []
    bumped: list[tuple[uuid.UUID, ...]] = []
    added: list[object] = []
    flushed = 0

    class _InsertSession:
        """记录添加与刷新操作的模拟会话。"""

        def add(self, row: object) -> None:
            """保存待写入实体。Args: row。"""
            added.append(row)

        async def flush(self) -> None:
            """累计刷新调用次数。"""
            nonlocal flushed
            flushed += 1

    async def _lock_base(_session: object, identity: uuid.UUID) -> bool:
        """记录库锁获取。Args: _session, identity。"""
        locked_bases.append(identity)
        return True

    async def _bump(_session: object, ids: tuple[uuid.UUID, ...]) -> None:
        """记录内容修订号递增。Args: _session, ids。"""
        bumped.append(tuple(ids))

    monkeypatch.setattr(content_lock, "base", _lock_base)
    monkeypatch.setattr(content_lock, "bump_content_revision", _bump)

    write = crud.document.DocumentWrite(
        document_id=DOC,
        base_id=BASE,
        source_id=uuid.uuid4(),
        external_ref="ref",
        title="手册.md",
        media_type="text/markdown",
        object_key="k",
        byte_size=12,
        content_hash="a" * 64,
    )
    row = await crud.document.insert_document(
        cast(AsyncSession, _InsertSession()), write
    )
    assert row is added[0]
    assert row.id == DOC
    assert row.status == "pending"
    assert row.chunk_count == 0
    assert flushed == 1
    assert locked_bases == [BASE]
    assert bumped == [(BASE,)]


async def test_mark_requeued_and_delete_document_respect_is_locked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证已持锁调用跳过重复加锁且直接调用仍获取文档协调锁。

    Args: monkeypatch。
    """
    locks: list[uuid.UUID] = []
    bumped: list[tuple[uuid.UUID, ...]] = []

    class _CrudSession:
        """模拟执行更新和删除并返回单行受影响的会话。"""

        def __init__(self) -> None:
            """初始化会话属性字典与标量查询计数。"""
            self.info: dict[object, object] = {}
            self.scalar_calls = 0

        async def execute(self, _stmt: object) -> SimpleNamespace:
            """返回固定受影响行数 1。Args: _stmt。"""
            return SimpleNamespace(rowcount=1)

        async def scalar(self, _stmt: object) -> uuid.UUID:
            """记录标量查询并返回知识库标识。Args: _stmt。"""
            self.scalar_calls += 1
            return BASE

    async def _lock_doc(_session: object, identity: uuid.UUID) -> None:
        """记录文档协调锁获取。Args: _session, identity。"""
        locks.append(identity)

    async def _bump_docs(_session: object, ids: tuple[uuid.UUID, ...]) -> None:
        """记录文档修订号递增。Args: _session, ids。"""
        bumped.append(tuple(ids))

    monkeypatch.setattr(content_lock, "document", _lock_doc)
    monkeypatch.setattr(content_lock, "bump_document_revisions", _bump_docs)
    monkeypatch.setattr(content_lock, "bump_content_revision", _bump_docs)
    monkeypatch.setattr(
        crud.document, "dialect_name_of", lambda _session: "mysql"
    )

    session = _CrudSession()
    assert (
        await crud.document.mark_requeued(
            cast(AsyncSession, session), DOC, None
        )
        == 1
    )
    assert (
        await crud.document.mark_requeued(
            cast(AsyncSession, session), DOC, None, is_locked=True
        )
        == 1
    )
    assert locks == [DOC]

    locks.clear()
    assert (
        await crud.document.delete_document(
            cast(AsyncSession, session),
            DOC,
            is_locked=True,
            base_id=BASE,
        )
        == 1
    )
    assert locks == []
    assert session.scalar_calls == 0

    assert (
        await crud.document.delete_document(cast(AsyncSession, session), DOC)
        == 1
    )
    assert locks == [DOC]
    assert session.scalar_calls == 1


async def test_requeue_document_passes_is_locked_after_acquiring_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证文档重新解析持锁后以 is_locked=True 调用重排更新。

    Args: monkeypatch。
    """
    doc_locks: list[uuid.UUID] = []
    requeue_flags: list[bool] = []
    queued: list[uuid.UUID] = []
    row = SimpleNamespace(
        id=DOC,
        base_id=BASE,
        source_id=uuid.uuid4(),
        title="手册.md",
        media_type="",
        byte_size=12,
        status="failed",
        failure_reason="err",
        chunk_count=0,
        object_key="k",
        created_at=datetime.now(UTC),
        ready_at=None,
        source_revision_state=None,
        ingest_generation=None,
    )

    async def _lock_doc(_session: object, identity: uuid.UUID) -> None:
        """记录文档锁获取。Args: _session, identity。"""
        doc_locks.append(identity)

    async def _get_doc(_session: object, _identity: uuid.UUID) -> object:
        """返回预设失败文档记录。Args: _session, _identity。"""
        return row

    async def _mark_requeued(
        _session: object,
        _doc_id: uuid.UUID,
        _generation: uuid.UUID | None,
        *,
        is_locked: bool = False,
    ) -> int:
        """记录重排锁标志并返回更新成功。

        Args: _session, _doc_id, _generation, is_locked。
        """
        requeue_flags.append(is_locked)
        return 1

    def _queue(
        _session: object,
        _stream: object,
        _group: StreamGroup,
        out: document_service.DocumentOut,
        _generation: uuid.UUID | None = None,
    ) -> None:
        """记录入队文档标识。

        Args: _session, _stream, _group, out, _generation。
        """
        queued.append(out.id)

    monkeypatch.setattr(content_lock, "document", _lock_doc)
    monkeypatch.setattr(crud.document, "get_document", _get_doc)
    monkeypatch.setattr(crud.document, "mark_requeued", _mark_requeued)
    monkeypatch.setattr(document_service, "queue_ingest", _queue)

    out = await document_service.requeue_document(
        cast(AsyncSession, SimpleNamespace(info={})),
        cast(StreamLike, object()),
        StreamGroup(stream="s", group="g", consumer="c"),
        DOC,
        True,
    )
    assert out.id == DOC
    assert doc_locks == [DOC]
    assert requeue_flags == [True]
    assert queued == [DOC]


async def test_drop_base_and_drop_document_avoid_redundant_reads_and_locks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删库先锁后删且 404 不触及分库，删文档单次加锁并处理并发消失。

    Args: monkeypatch。
    """
    locked_bases: list[bool] = [False, True]
    purged_called = 0
    base_after_hooks: list[object] = []

    class _BaseSession:
        """按预设序列返回锁查询与删除结果的模拟会话。"""

        def __init__(self) -> None:
            """初始化会话上下文。"""
            self.info: dict[object, object] = {}

        async def execute(self, statement: object) -> SimpleNamespace:
            """按语句类型模拟锁检查与删除执行。Args: statement。"""
            sql = str(statement)
            if sql.lstrip().upper().startswith("DELETE"):
                return SimpleNamespace(rowcount=1)
            exists = locked_bases.pop(0)
            return SimpleNamespace(
                scalar_one_or_none=lambda: BASE if exists else None
            )

        async def scalars(self, _statement: object) -> SimpleNamespace:
            """返回空标量序列供分库清理查询。Args: _statement。"""
            return SimpleNamespace(all=list)

    async def _record_purge(*_args: object, **_kwargs: object) -> None:
        """记录分库清理调用次数。Args: _args, _kwargs。"""
        nonlocal purged_called
        purged_called += 1

    monkeypatch.setattr(
        crud.knowledge_base, "purge_base_vectors", _record_purge
    )
    monkeypatch.setattr(crud.knowledge_base, "is_split_vector", lambda _s: True)
    monkeypatch.setattr(
        content_lock, "dialect_name_of", lambda _session: "postgresql"
    )
    monkeypatch.setattr(
        library_service,
        "after_commit",
        lambda _s, fn: base_after_hooks.append(fn),
    )
    session = _BaseSession()
    store = FakeObjectStore()
    with pytest.raises(KnowledgeBaseNotFound):
        await library_service.drop_base(
            cast(AsyncSession, session), cast(ObjectStore, store), BASE
        )
    assert purged_called == 0
    assert base_after_hooks == []

    await library_service.drop_base(
        cast(AsyncSession, session), cast(ObjectStore, store), BASE
    )
    assert purged_called == 1
    assert len(base_after_hooks) == 1
    assert locked_bases == []

    doc_locks: list[uuid.UUID] = []
    delete_calls: list[tuple[bool, uuid.UUID | None]] = []
    after_hooks: list[object] = []
    doc_row = SimpleNamespace(
        id=DOC,
        base_id=BASE,
        object_key=f"knowledge/{BASE}/{DOC}.md",
    )

    async def _record_doc_lock(_session: object, identity: uuid.UUID) -> None:
        """记录文档锁获取。Args: _session, identity。"""
        doc_locks.append(identity)

    async def _read_doc(_session: object, _identity: uuid.UUID) -> object:
        """返回预置文档记录。Args: _session, _identity。"""
        return doc_row

    async def _fake_delete_doc(
        _session: object,
        _doc_id: uuid.UUID,
        *,
        is_locked: bool = False,
        base_id: uuid.UUID | None = None,
    ) -> int:
        """记录删除参数并按顺序返回受影响行数。

        Args: _session, _doc_id, is_locked, base_id。
        """
        delete_calls.append((is_locked, base_id))
        return 0 if len(delete_calls) == 1 else 1

    monkeypatch.setattr(content_lock, "document", _record_doc_lock)
    monkeypatch.setattr(crud.document, "get_document", _read_doc)
    monkeypatch.setattr(crud.document, "delete_document", _fake_delete_doc)
    monkeypatch.setattr(
        document_service,
        "after_commit",
        lambda _s, fn: after_hooks.append(fn),
    )

    fake_session = cast(AsyncSession, SimpleNamespace(info={}))
    with pytest.raises(DocumentNotFound):
        await document_service.drop_document(
            fake_session, cast(ObjectStore, store), DOC
        )
    assert after_hooks == []

    await document_service.drop_document(
        fake_session, cast(ObjectStore, store), DOC
    )
    assert doc_locks == [DOC, DOC]
    assert delete_calls == [(True, BASE), (True, BASE)]
    assert len(after_hooks) == 1
