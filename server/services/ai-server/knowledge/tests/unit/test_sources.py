"""验证来源层对象键规则、上传取件与注册表分派行为。"""

import uuid
from typing import Any

import pytest

from knowledge_server.apps.knowledge.services.sources import (
    UPLOAD_KIND,
    DuplicateSource,
    KnowledgeSource,
    SourceDeps,
    SourceUnavailable,
    UnknownSource,
    UploadSource,
    base_prefix,
    build_sources,
    document_key,
    preview_key,
    source_for,
    source_kinds,
    staging_key,
    suffix_of,
)
from lib.errors import AppError
from lib.objectstore import (
    ObjectNotFound,
    ObjectStat,
    ObjectStoreError,
    ObjectStoreUnavailable,
)

BASE = uuid.UUID("00000000-0000-7000-8000-000000000001")  # 示例知识库标识
DOC = uuid.UUID("00000000-0000-7000-8000-000000000002")  # 示例文档标识


@pytest.mark.parametrize(
    ("filename", "expected"),
    [
        ("手册.docx", ".docx"),
        ("HANDBOOK.DOCX", ".docx"),
        ("没有后缀", ""),
        ("a.tar.gz", ".gz"),
        ("evil.../../etc", ""),
        ("a.exe1234567890123", ""),
        ("a.", ""),
    ],
)
def test_only_a_safe_suffix_makes_it_into_the_key(
    filename: str, expected: str
) -> None:
    """验证仅安全后缀会进入对象键。Args: filename, expected。"""
    assert suffix_of(filename) == expected


def test_keys_carry_the_base_and_document() -> None:
    """验证文档对象键包含知识库与文档标识且位于库前缀下。"""
    key = document_key(BASE, DOC, ".md")
    assert str(BASE) in key
    assert str(DOC) in key
    assert key.endswith(".md")
    assert key.startswith(base_prefix(BASE))


def test_staging_is_outside_the_final_prefix() -> None:
    """验证暂存对象键位于正式库前缀之外。"""
    assert not staging_key(BASE, DOC, ".md").startswith(base_prefix(BASE))


def test_docx_preview_lands_under_the_document_private_prefix() -> None:
    """验证文档预览对象键位于对应文档私有前缀下。"""
    assert preview_key(BASE, DOC) == f"knowledge/{BASE}/{DOC}/preview.pdf"


class _Store:
    """模拟对象存储读取与元信息查询的替身。"""

    def __init__(
        self, content: bytes | None, content_type: str = "text/plain"
    ) -> None:
        """初始化预置字节与内容类型。Args: content, content_type。"""
        self._content = content
        self._content_type = content_type
        self.error: Exception | None = None

    async def stat(self, key: str) -> ObjectStat | None:
        """返回预置对象元信息或抛出预置异常。Args: key。"""
        if self.error is not None:
            raise self.error
        if self._content is None:
            raise ObjectNotFound(key)
        return ObjectStat(
            key=key,
            size_bytes=len(self._content),
            content_type=self._content_type,
            etag="e",
        )

    async def get_bytes(self, key: str) -> bytes:
        """返回预置对象字节内容。Args: key。"""
        if self._content is None:
            raise ObjectNotFound(key)
        return self._content


def _upload(store: _Store) -> UploadSource:
    """基于存储替身构建上传来源。Args: store。"""
    return UploadSource(store=store)  # pyright: ignore[reportArgumentType]


async def test_fetch_names_the_item_after_the_key() -> None:
    """验证取件结果以对象键尾段命名并保留内容与类型。"""
    body = "# 标题".encode()
    made = await _upload(_Store(body)).fetch({}, f"knowledge/{BASE}/{DOC}.md")
    assert made.filename == f"{DOC}.md"
    assert made.content == body
    assert made.media_type == "text/plain"


async def test_a_missing_object_is_not_retryable() -> None:
    """验证对象缺失时会抛出不可重试的文件不存在异常。"""
    with pytest.raises(FileNotFoundError):
        await _upload(_Store(None)).fetch({}, "k")


async def test_a_flaky_store_is_retryable() -> None:
    """验证对象存储临时不可用会转换为可重试来源错误。"""
    store = _Store(b"x")
    store.error = ObjectStoreUnavailable("抖了一下")
    with pytest.raises(SourceUnavailable) as caught:
        await _upload(store).fetch({}, "k")
    assert caught.value.is_retryable is True


async def test_an_unknown_store_error_is_not_retryable() -> None:
    """验证未知存储错误转为不可重试错误且不泄漏内部细节。"""
    store = _Store(b"x")
    store.error = ObjectStoreError("private-store-details")
    with pytest.raises(AppError) as caught:
        await _upload(store).fetch({}, "private-object-key")
    assert caught.value.code == 52302
    assert caught.value.is_retryable is False
    assert "private-" not in str(caught.value)


async def test_upload_discovers_nothing_on_purpose() -> None:
    """验证上传来源的发现接口固定返回空页与空游标。"""
    page = await _upload(_Store(b"x")).discover({}, None)
    assert page.items == ()
    assert page.cursor is None


def test_the_registry_dispatches_by_kind() -> None:
    """验证来源注册表按类型正确分派实例。"""
    sources = build_sources(
        SourceDeps(store=_Store(b"x"))  # pyright: ignore[reportArgumentType]
    )
    assert source_for(UPLOAD_KIND, sources).kind == UPLOAD_KIND


def test_an_unknown_kind_raises_by_name() -> None:
    """验证查询未注册来源类型时按名称报错。"""
    sources = build_sources(
        SourceDeps(store=_Store(b"x"))  # pyright: ignore[reportArgumentType]
    )
    with pytest.raises(UnknownSource, match="没有叫 erp 的来源"):
        source_for("erp", sources)


def test_duplicate_kinds_are_caught_at_assembly() -> None:
    """验证重复注册同一来源类型时会报错。"""
    twin: tuple[KnowledgeSource, ...] = (
        _upload(_Store(b"x")),
        _upload(_Store(b"y")),
    )
    with pytest.raises(DuplicateSource):
        source_kinds(twin)


def test_upload_declares_an_empty_config_schema() -> None:
    """验证上传来源声明对象型空配置模式。"""
    schema: dict[str, Any] = dict(_upload(_Store(b"x")).config_schema())
    assert schema["type"] == "object"
