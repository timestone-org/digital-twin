"""验证文档上传签发、登记去重、哈希计算与预览读取契约。"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.errors import (
    DuplicateDocument,
    FigureBytesGone,
    ObjectStoreDown,
    RawBytesGone,
    UnsupportedRawItem,
    UploadNotFound,
)
from knowledge_server.apps.knowledge.schemas import (
    RegisterDocumentIn,
    UploadTicketIn,
)
from knowledge_server.apps.knowledge.services import document_service
from knowledge_server.apps.knowledge.services.sources import (
    document_key,
    preview_key,
    staging_key,
)
from knowledge_server.settings import MAX_RAW_BYTES
from lib.objectstore import (
    ObjectNotFound,
    ObjectStore,
    ObjectStoreUnavailable,
    PresignedPost,
    UploadLimits,
)

BASE = uuid.UUID("00000000-0000-7000-8000-000000000001")  # 测试知识库标识
DOC = uuid.UUID("00000000-0000-7000-8000-000000000002")  # 测试文档标识


class _Store:
    """记录读写操作轨迹的内存对象存储替身。"""

    def __init__(self) -> None:
        """初始化内存对象表及操作记录。"""
        self.objects: dict[str, bytes] = {}
        self.copied: list[tuple[str, str]] = []
        self.deleted: list[str] = []
        self.limits: UploadLimits | None = None
        self.ttl: int = 0

    async def presign_post(
        self,
        key: str,
        *,
        content_type: str,
        limits: UploadLimits,
        ttl_s: int,
    ) -> PresignedPost:
        """记录上传策略并返回模拟直传凭证。

        Args: key, content_type, limits, ttl_s。
        """
        del content_type
        self.limits = limits
        self.ttl = ttl_s
        return PresignedPost(
            url="http://store",
            fields={"key": key},
            key=key,
            expires_seconds=ttl_s,
        )

    async def get_bytes(self, key: str) -> bytes:
        """按对象键读取内存中的字节内容。

        Args: key。
        """
        try:
            return self.objects[key]
        except KeyError as error:
            raise ObjectNotFound(key) from error

    async def copy(self, source_key: str, target_key: str) -> None:
        """复制对象并记录拷贝轨迹。

        Args: source_key, target_key。
        """
        self.copied.append((source_key, target_key))
        self.objects[target_key] = self.objects[source_key]

    async def delete(self, key: str) -> None:
        """删除对象并记录删除轨迹。

        Args: key。
        """
        self.deleted.append(key)
        self.objects.pop(key, None)


def _ticket(filename: str, size: int = 10) -> UploadTicketIn:
    """构造测试用上传凭证请求。

    Args: filename, size。
    """
    return UploadTicketIn(filename=filename, size_bytes=size)


async def test_a_ticket_encodes_the_document_id_into_the_key() -> None:
    """验证签发的对象键包含知识库标识、文档标识与后缀。"""
    store = _Store()
    made = await document_service.presign_upload(
        store,  # pyright: ignore[reportArgumentType]
        BASE,
        _ticket("手册.md"),
        (),
    )
    assert str(made.document_id) in made.object_key
    assert str(BASE) in made.object_key
    assert made.object_key.endswith(".md")


async def test_the_size_limit_is_signed_into_the_policy() -> None:
    """验证上传大小上限会写入签名策略。"""
    store = _Store()
    await document_service.presign_upload(
        store,  # pyright: ignore[reportArgumentType]
        BASE,
        _ticket("手册.md"),
        (),
    )
    assert store.limits is not None
    assert store.limits.max_bytes == MAX_RAW_BYTES
    assert store.limits.min_bytes >= 1


async def test_a_zero_byte_file_is_refused_by_the_policy() -> None:
    """验证签名策略会拒绝零字节文件上传。"""
    store = _Store()
    await document_service.presign_upload(
        store,  # pyright: ignore[reportArgumentType]
        BASE,
        _ticket("手册.md"),
        (),
    )
    assert store.limits is not None
    assert store.limits.min_bytes > 0


@pytest.mark.parametrize("filename", ["图纸.pdf", "没有后缀", "a.exe"])
async def test_an_unsupported_format_is_refused_before_signing(
    filename: str,
) -> None:
    """验证不支持的文件格式在签发前被拒绝。

    Args: filename。
    """
    with pytest.raises(UnsupportedRawItem):
        await document_service.presign_upload(
            _Store(),  # pyright: ignore[reportArgumentType]
            BASE,
            _ticket(filename),
            (),
        )


async def test_a_file_over_the_limit_is_refused_before_signing() -> None:
    """验证超过大小上限的请求在签发前被拒绝。"""
    with pytest.raises(UnsupportedRawItem, match="超过上限"):
        await document_service.presign_upload(
            _Store(),  # pyright: ignore[reportArgumentType]
            BASE,
            _ticket("手册.md", MAX_RAW_BYTES + 1),
            (),
        )


async def test_the_hash_is_computed_on_our_side() -> None:
    """验证服务端独立计算上传内容的摘要与字节大小。"""
    store = _Store()
    store.objects["staging"] = b"hello"
    digest, size = await document_service._hashed(
        store,  # pyright: ignore[reportArgumentType]
        "staging",
    )
    assert size == 5
    assert len(digest) == 64


async def test_the_same_bytes_always_hash_the_same() -> None:
    """验证相同内容多次计算的摘要结果一致。"""
    store = _Store()
    store.objects["a"] = b"same"
    store.objects["b"] = b"same"
    first, _ = await document_service._hashed(
        store,  # pyright: ignore[reportArgumentType]
        "a",
    )
    second, _ = await document_service._hashed(
        store,  # pyright: ignore[reportArgumentType]
        "b",
    )
    assert first == second


class _StuckDeleteStore(_Store):
    """删除操作固定抛出不可用异常的对象存储替身。"""

    async def delete(self, key: str) -> None:
        """模拟对象删除失败。

        Args: key。
        """
        raise ObjectStoreUnavailable(key)


def _registration(
    monkeypatch: pytest.MonkeyPatch,
    *,
    is_duplicate: bool,
    is_registered: bool = False,
) -> None:
    """替换文档登记流程依赖的数据访问函数。

    Args: monkeypatch, is_duplicate, is_registered（标识是否已登记）。
    """
    inserted: list[bool] = [is_registered]

    async def source(*_args: object) -> SimpleNamespace:
        """返回模拟的数据来源记录。

        Args: *_args。
        """
        return SimpleNamespace(id=uuid.uuid4())

    async def has_hash(*_args: object) -> bool:
        """返回预设的哈希重复状态。

        Args: *_args。
        """
        return is_duplicate

    async def insert(*_args: object) -> SimpleNamespace:
        """模拟文档写入并返回已刷新的文档记录。

        Args: *_args。
        """
        if is_duplicate:
            raise IntegrityError("insert", {}, Exception("唯一键冲突"))
        inserted[0] = True
        return _doc_row()

    def _doc_row() -> SimpleNamespace:
        """构造模拟文档行对象。"""
        return SimpleNamespace(
            id=DOC,
            base_id=BASE,
            source_id=uuid.uuid4(),
            title="手册.md",
            media_type="",
            byte_size=5,
            status="pending",
            failure_reason="",
            chunk_count=0,
            object_key="final",
            created_at=datetime.now(UTC),
            ready_at=None,
        )

    async def row(*_args: object) -> SimpleNamespace | None:
        """按已登记状态返回模拟文档记录。

        Args: *_args。
        """
        if not inserted[0]:
            return None
        return _doc_row()

    monkeypatch.setattr(crud.source, "find_source_by_kind", source)
    monkeypatch.setattr(crud.document, "has_content_hash", has_hash)
    monkeypatch.setattr(crud.document, "insert_document", insert)
    monkeypatch.setattr(crud.document, "get_document", row)


class _Session:
    """记录事务开启状态的占位数据库会话。"""

    def __init__(self) -> None:
        """初始化为已开启事务状态。"""
        self.is_open = True
        self.info: dict[object, object] = {}

    def in_transaction(self) -> bool:
        """返回当前是否处于事务中。"""
        return self.is_open

    async def commit(self) -> None:
        """提交并关闭模拟事务状态。"""
        self.is_open = False


class _WatchingStore(_Store):
    """记录对象存储调用期间事务状态的替身。"""

    def __init__(self, session: _Session) -> None:
        """初始化待观察会话与状态记录。

        Args: session。
        """
        super().__init__()
        self.session = session
        self.open_during_io: list[bool] = []

    async def get_bytes(self, key: str) -> bytes:
        """记录读取对象时的事务状态并读取内容。

        Args: key。
        """
        self.open_during_io.append(self.session.in_transaction())
        return await super().get_bytes(key)

    async def copy(self, source_key: str, target_key: str) -> None:
        """记录复制对象时的事务状态并执行复制。

        Args: source_key, target_key。
        """
        self.open_during_io.append(self.session.in_transaction())
        await super().copy(source_key, target_key)


async def _register(store: _Store, session: _Session | None = None) -> str:
    """调用文档登记接口并返回登记标题。

    Args: store, session。
    """
    made = await document_service.register_upload(
        cast("AsyncSession", session or _Session()),
        cast("ObjectStore", store),
        BASE,
        RegisterDocumentIn(document_id=DOC, filename="手册.md"),
        (),
    )
    return made.title


async def test_a_duplicate_leaves_no_bytes_behind(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重复登记时会清理暂存对象。

    Args: monkeypatch。
    """
    _registration(monkeypatch, is_duplicate=True)
    store = _Store()
    store.objects[staging_key(BASE, DOC, ".md")] = b"hello"

    with pytest.raises(DuplicateDocument):
        await _register(store)

    assert store.objects == {}


async def test_a_registration_moves_the_bytes_out_of_staging(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证成功登记后会将暂存对象移至正式路径。

    Args: monkeypatch。
    """
    _registration(monkeypatch, is_duplicate=False)
    store = _Store()
    staging = staging_key(BASE, DOC, ".md")
    final = document_key(BASE, DOC, ".md")
    store.objects[staging] = b"hello"

    assert await _register(store) == "手册.md"

    assert store.objects == {final: b"hello"}
    assert store.copied == [(staging, final)]
    assert store.deleted == [staging]


async def test_a_failed_staging_delete_does_not_fail_the_registration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除暂存对象失败不影响登记成功。

    Args: monkeypatch。
    """
    _registration(monkeypatch, is_duplicate=False)
    store = _StuckDeleteStore()
    store.objects[staging_key(BASE, DOC, ".md")] = b"hello"

    assert await _register(store) == "手册.md"
    assert document_key(BASE, DOC, ".md") in store.objects


async def test_no_transaction_stays_open_across_the_object_store(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证访问对象存储前已释放数据库事务。

    Args: monkeypatch。
    """
    _registration(monkeypatch, is_duplicate=False)
    session = _Session()
    store = _WatchingStore(session)
    store.objects[staging_key(BASE, DOC, ".md")] = b"hello"

    await _register(store, session)

    assert store.open_during_io == [False, False]


async def test_registering_before_the_bytes_landed_is_a_4xx(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证暂存对象不存在时登记返回冲突状态。

    Args: monkeypatch。
    """
    _registration(monkeypatch, is_duplicate=False)

    with pytest.raises(UploadNotFound) as caught:
        await _register(_Store())

    assert caught.value.http_status == 409


async def test_registering_the_same_id_twice_is_a_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重复登记同一文档标识时抛出重复冲突异常。

    Args: monkeypatch。
    """
    _registration(monkeypatch, is_duplicate=False, is_registered=True)

    with pytest.raises(DuplicateDocument, match="登记过"):
        await _register(_Store())


class _DownStore(_Store):
    """签发凭证固定失败的对象存储替身。"""

    async def presign_post(
        self,
        key: str,
        *,
        content_type: str,
        limits: UploadLimits,
        ttl_s: int,
    ) -> PresignedPost:
        """模拟签发直传凭证时存储不可用。

        Args: key, content_type, limits, ttl_s。
        """
        del content_type, limits, ttl_s
        raise ObjectStoreUnavailable(key)


async def test_a_store_outage_while_signing_is_a_503() -> None:
    """验证签发阶段存储不可用时映射为 503 异常。"""
    with pytest.raises(ObjectStoreDown) as caught:
        await document_service.presign_upload(
            _DownStore(),  # pyright: ignore[reportArgumentType]
            BASE,
            _ticket("手册.md"),
            (),
        )
    assert caught.value.http_status == 503


@dataclass(frozen=True)
class _Document:
    """预览读取只需要的文档行字段。"""

    id: uuid.UUID = DOC
    base_id: uuid.UUID = BASE
    title: str = "系统图.docx"
    object_key: str = f"knowledge/{BASE}/{DOC}.docx"
    content_hash: str = "a" * 64


def _document(
    monkeypatch: pytest.MonkeyPatch, row: _Document | None = None
) -> None:
    """替换文档查询接口以返回预设文档记录。

    Args: monkeypatch, row。
    """
    registered = _Document() if row is None else row

    async def read(_session: object, _document_id: uuid.UUID) -> _Document:
        """返回预设文档记录。

        Args: _session, _document_id。
        """
        return registered

    monkeypatch.setattr(crud.document, "get_document", read)


@pytest.mark.parametrize(
    "read",
    [document_service.read_raw, document_service.read_preview],
    ids=["raw", "preview"],
)
async def test_native_pdf_is_read_inline_after_releasing_the_transaction(
    monkeypatch: pytest.MonkeyPatch,
    read: Callable[
        [AsyncSession, ObjectStore, uuid.UUID],
        Awaitable[document_service.RawBytes],
    ],
) -> None:
    """验证原生 PDF 在释放事务后以内联方式读取。

    Args: monkeypatch, read。
    """
    row = _Document(title="规程.pdf", object_key=f"knowledge/{BASE}/{DOC}.pdf")
    _document(monkeypatch, row)
    store = _Store()
    pdf = b"%PDF-1.7\noriginal"
    store.objects[row.object_key] = pdf
    get_bytes = store.get_bytes

    async with AsyncSession() as session:
        await session.begin()

        async def read_bytes(key: str) -> bytes:
            """断言无活跃事务后委托读取对象字节。

            Args: key。
            """
            assert not session.in_transaction()
            return await get_bytes(key)

        monkeypatch.setattr(store, "get_bytes", read_bytes)
        made = await read(session, cast(ObjectStore, store), DOC)

    assert made.content == pdf
    assert made.media_type == "application/pdf"
    assert made.filename == "规程.pdf"
    assert made.etag == row.content_hash
    assert made.is_inline is True
    assert made.is_fallback is False


async def test_preview_prefers_the_pdf_derivative(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览读取优先返回有效的 PDF 派生件。

    Args: monkeypatch。
    """
    _document(monkeypatch)
    store = _Store()
    pdf = b"%PDF-1.7\nshape"
    store.objects[preview_key(BASE, DOC)] = pdf

    async with AsyncSession() as session:
        made = await document_service.read_preview(
            session, cast(ObjectStore, store), DOC
        )

    assert made.content == pdf
    assert made.media_type == "application/pdf"
    assert made.filename == "系统图.pdf"
    assert made.is_fallback is False


@pytest.mark.parametrize(
    "derivative", [None, b"invalid PDF"], ids=["missing", "invalid"]
)
async def test_docx_preview_falls_back_when_the_derivative_is_unusable(
    monkeypatch: pytest.MonkeyPatch, derivative: bytes | None
) -> None:
    """验证派生 PDF 缺失或损坏时回退返回原 DOCX。

    Args: monkeypatch, derivative。
    """
    _document(monkeypatch)
    store = _Store()
    store.objects[_Document().object_key] = b"docx"
    if derivative is not None:
        store.objects[preview_key(BASE, DOC)] = derivative

    async with AsyncSession() as session:
        made = await document_service.read_preview(
            session, cast(ObjectStore, store), DOC
        )

    assert made.content == b"docx"
    assert made.media_type.endswith("wordprocessingml.document")
    assert made.is_fallback is True


async def test_preview_rejects_an_unsupported_format(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览读取会拒绝不支持的文档格式。

    Args: monkeypatch。
    """
    _document(
        monkeypatch,
        _Document(title="规程.md", object_key=f"knowledge/{BASE}/{DOC}.md"),
    )
    async with AsyncSession() as session:
        with pytest.raises(UnsupportedRawItem, match="DOCX"):
            await document_service.read_preview(
                session, cast(ObjectStore, _Store()), DOC
            )


class _BrokenReadStore(_Store):
    """按配置在读取指定键时抛出对象存储不可用异常的替身。"""

    def __init__(self, *, fail_keys: frozenset[str] | None = None) -> None:
        """初始化故障键集合。Args: fail_keys。"""
        super().__init__()
        self._fail_keys = fail_keys

    async def get_bytes(self, key: str) -> bytes:
        """命中故障键时抛出不可用异常，否则委托父类读取。Args: key。"""
        if self._fail_keys is None or key in self._fail_keys:
            raise ObjectStoreUnavailable(key)
        return await super().get_bytes(key)


async def test_read_figure_maps_object_store_error_to_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证插图读取遇对象存储故障返 503 且缺件仍返 410。Args: monkeypatch。"""
    figure_id = uuid.uuid4()
    row = SimpleNamespace(
        object_key=f"knowledge/figures/{DOC}/{figure_id}.png",
        media_type="image/png",
        content_hash="f" * 64,
    )

    async def _get_figure(*_args: object) -> SimpleNamespace:
        """返回预置插图元数据记录。Args: _args。"""
        return row

    monkeypatch.setattr(crud.figure, "get_figure", _get_figure)
    async with AsyncSession() as session:
        with pytest.raises(ObjectStoreDown) as outage:
            await document_service.read_figure(
                session, cast(ObjectStore, _BrokenReadStore()), DOC, figure_id
            )
        assert outage.value.http_status == 503
        with pytest.raises(FigureBytesGone) as gone:
            await document_service.read_figure(
                session, cast(ObjectStore, _Store()), DOC, figure_id
            )
        assert gone.value.http_status == 410


async def test_read_raw_maps_object_store_error_to_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证原件读取遇对象存储故障返 503 且缺件仍返 410。Args: monkeypatch。"""
    _document(monkeypatch)
    async with AsyncSession() as session:
        with pytest.raises(ObjectStoreDown) as outage:
            await document_service.read_raw(
                session, cast(ObjectStore, _BrokenReadStore()), DOC
            )
        assert outage.value.http_status == 503
        with pytest.raises(RawBytesGone) as gone:
            await document_service.read_raw(
                session, cast(ObjectStore, _Store()), DOC
            )
        assert gone.value.http_status == 410


async def test_read_preview_maps_object_store_error_to_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预览读取在派生件与回退原件遇存储故障时均返 503。

    Args: monkeypatch。
    """
    row = _Document()
    _document(monkeypatch, row)
    async with AsyncSession() as session:
        with pytest.raises(ObjectStoreDown) as preview_outage:
            await document_service.read_preview(
                session,
                cast(
                    ObjectStore,
                    _BrokenReadStore(
                        fail_keys=frozenset({preview_key(BASE, DOC)})
                    ),
                ),
                DOC,
            )
        assert preview_outage.value.http_status == 503

        with pytest.raises(ObjectStoreDown) as fallback_outage:
            await document_service.read_preview(
                session,
                cast(
                    ObjectStore,
                    _BrokenReadStore(fail_keys=frozenset({row.object_key})),
                ),
                DOC,
            )
        assert fallback_outage.value.http_status == 503
