"""验证摄取图片存储键生成、去重编号、边界校验与分块关联契约。"""

import uuid
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from typing import Any, cast

import pytest

from knowledge_server.apps.knowledge.crud.figure import FigureWrite
from knowledge_server.apps.knowledge.services import ingest_figures
from knowledge_server.apps.knowledge.services.chunking import Chunk
from knowledge_server.apps.knowledge.services.parsing import (
    Figure,
    ParsedDocument,
)
from lib.objectstore import ObjectStoreError

BASE = uuid.UUID("00000000-0000-7000-8000-000000000001")  # 测试知识库标识
DOCUMENT = uuid.UUID("00000000-0000-7000-8000-000000000002")  # 测试文档标识


class _Store:
    """记录写入对象并支持模拟故障的存储替身。"""

    def __init__(self, *, should_fail: bool = False) -> None:
        """初始化对象记录与故障开关。

        Args: should_fail。
        """
        self.objects: dict[str, bytes] = {}
        self.types: dict[str, str] = {}
        self.should_fail = should_fail

    async def put_bytes(
        self, key: str, content: bytes, *, content_type: str
    ) -> None:
        """保存字节内容或按配置抛出存储异常。

        Args: key, content, content_type。
        """
        if self.should_fail:
            raise ObjectStoreError("桶不理人")
        self.objects[key] = content
        self.types[key] = content_type


@asynccontextmanager
async def _no_session() -> AsyncIterator[None]:
    """提供空事务上下文。"""
    yield None


def _sessions() -> Any:
    """返回空事务上下文工厂。"""
    return _no_session


def _figure(ref: str, content: bytes, **rest: Any) -> Figure:
    """构造测试图片对象。

    Args: ref, content, rest。
    """
    return Figure(
        ref=ref,
        content=content,
        media_type=rest.pop("media_type", "image/png"),
        **rest,
    )


def _parsed(*figures: Figure) -> ParsedDocument:
    """构造仅包含指定图片的解析结果。

    Args: figures。
    """
    return ParsedDocument(title="a.pdf", blocks=(), figures=figures)


@pytest.fixture
def written(monkeypatch: pytest.MonkeyPatch) -> list[Sequence[FigureWrite]]:
    """拦截图片记录写入并收集待落库行。

    Args: monkeypatch。
    """
    seen: list[Sequence[FigureWrite]] = []

    async def _replace(
        session: object,
        base_id: uuid.UUID,
        document_id: uuid.UUID,
        rows: Sequence[FigureWrite],
    ) -> dict[str, uuid.UUID]:
        """记录图片行并返回模拟标识映射。

        Args: session, base_id, document_id, rows。
        """
        del session, base_id, document_id
        seen.append(rows)
        return {one.content_hash: uuid.uuid4() for one in rows}

    monkeypatch.setattr(ingest_figures.crud.figure, "replace_figures", _replace)
    return seen


async def test_a_document_without_figures_clears_rows_without_touching_store(
    written: list[Sequence[FigureWrite]],
) -> None:
    """验证无图文档不访问对象存储但仍清空既有图片记录。

    Args: written。
    """
    store = _Store()
    made = await ingest_figures.store_figures(
        _sessions(), store, (BASE, DOCUMENT), _parsed()
    )
    assert made == {}
    assert store.objects == {}
    assert written == [[]]


async def test_persist_figures_clears_stale_rows_when_empty(
    written: list[Sequence[FigureWrite]],
) -> None:
    """验证空图片集合持久化时仍清空既有图片记录。

    Args: written。
    """
    made = await ingest_figures.persist_figures(
        cast("Any", None),
        (BASE, DOCUMENT),
        ingest_figures.PreparedFigures([], {}),
    )
    assert made == {}
    assert written == [[]]


@pytest.mark.usefixtures("written")
async def test_the_key_is_the_content_hash_not_the_ordinal() -> None:
    """验证图片存储键基于内容哈希生成而非序号。"""
    store = _Store()
    await ingest_figures.store_figures(
        _sessions(), store, (BASE, DOCUMENT), _parsed(_figure("r1", b"png"))
    )
    digest = ingest_figures.hashed(b"png")
    key = next(iter(store.objects))
    assert digest in key
    assert key.startswith(f"knowledge/{BASE}/{DOCUMENT}/figures/")
    assert store.objects[key] == b"png"
    assert store.types[key] == "image/png"


@pytest.mark.parametrize(
    ("media_type", "suffix"),
    [
        ("image/jpeg", ".jpg"),
        ("image/png", ".png"),
        ("image/webp", ".webp"),
        ("image/tiff", ".bin"),
    ],
)
@pytest.mark.usefixtures("written")
async def test_the_suffix_comes_from_a_whitelist(
    media_type: str, suffix: str
) -> None:
    """验证图片对象后缀仅从允许的媒体类型白名单生成。

    Args: media_type, suffix。
    """
    store = _Store()
    await ingest_figures.store_figures(
        _sessions(),
        store,
        (BASE, DOCUMENT),
        _parsed(_figure("r1", b"x", media_type=media_type)),
    )
    assert next(iter(store.objects)).endswith(suffix)


async def test_the_same_image_twice_lands_as_one_row(
    written: list[Sequence[FigureWrite]],
) -> None:
    """验证重复图片仅保留一条记录且所有引用均映射到该记录。

    Args: written。
    """
    store = _Store()
    made = await ingest_figures.store_figures(
        _sessions(),
        store,
        (BASE, DOCUMENT),
        _parsed(_figure("r1", b"same"), _figure("r2", b"same")),
    )
    rows = written[0]
    assert len(rows) == 1
    assert [one.ordinal for one in rows] == [0]
    assert set(made) == {"r1", "r2"}
    assert made["r1"] == made["r2"]


async def test_the_ordinals_are_renumbered_after_dedupe(
    written: list[Sequence[FigureWrite]],
) -> None:
    """验证图片去重后按顺序连续重新编号。

    Args: written。
    """
    store = _Store()
    await ingest_figures.store_figures(
        _sessions(),
        store,
        (BASE, DOCUMENT),
        _parsed(_figure("r1", b"a"), _figure("r2", b"a"), _figure("r3", b"b")),
    )
    assert [one.ordinal for one in written[0]] == [0, 1]


async def test_the_bbox_is_flattened_into_named_corners(
    written: list[Sequence[FigureWrite]],
) -> None:
    """验证图片版面框转换为具名坐标字段保存。

    Args: written。
    """
    store = _Store()
    await ingest_figures.store_figures(
        _sessions(),
        store,
        (BASE, DOCUMENT),
        _parsed(_figure("r1", b"a", bbox=(10, 20, 30, 40), page=3)),
    )
    row = written[0][0]
    assert row.bbox == {"x0": 10, "y0": 20, "x1": 30, "y1": 40}
    assert row.page == 3


async def test_a_figure_without_a_bbox_stores_an_empty_object(
    written: list[Sequence[FigureWrite]],
) -> None:
    """验证缺少版面框的图片记录保存为空映射。

    Args: written。
    """
    store = _Store()
    await ingest_figures.store_figures(
        _sessions(), store, (BASE, DOCUMENT), _parsed(_figure("r1", b"a"))
    )
    assert written[0][0].bbox == {}


async def test_a_store_that_refuses_fails_the_whole_document(
    written: list[Sequence[FigureWrite]],
) -> None:
    """验证图片写入失败时整份文档摄取判为失败。

    Args: written。
    """
    with pytest.raises(ingest_figures.FigureStoreFailed):
        await ingest_figures.store_figures(
            _sessions(),
            _Store(should_fail=True),
            (BASE, DOCUMENT),
            _parsed(_figure("r1", b"a")),
        )
    assert written == []


def _chunk(*refs: str) -> Chunk:
    """构造关联指定图片引用的测试分块。

    Args: refs。
    """
    return Chunk(
        ordinal=0,
        text="正文",
        heading_path=(),
        token_count=2,
        figure_refs=refs,
    )


def test_links_number_the_figures_within_each_chunk() -> None:
    """验证分块与图片的关联序号在每个分块内独立编号。"""
    first, second = uuid.uuid4(), uuid.uuid4()
    one, two = uuid.uuid4(), uuid.uuid4()
    made = ingest_figures.links_of(
        [_chunk("a", "b"), _chunk("a")],
        [first, second],
        {"a": one, "b": two},
    )
    assert made == [(first, one, 0), (first, two, 1), (second, one, 0)]


def test_a_ref_with_no_bytes_behind_it_is_skipped() -> None:
    """验证缺失对应图片数据的引用在建立关联时被跳过。"""
    chunk_id, figure_id = uuid.uuid4(), uuid.uuid4()
    made = ingest_figures.links_of(
        [_chunk("gone", "here")], [chunk_id], {"here": figure_id}
    )
    assert made == [(chunk_id, figure_id, 0)]


def test_a_chunk_without_figures_makes_no_links() -> None:
    """验证不含图片引用的分块不产生关联记录。"""
    made = ingest_figures.links_of([_chunk()], [uuid.uuid4()], {})
    assert made == []


def test_links_deduplicate_same_figure_id_within_a_single_chunk() -> None:
    """验证同分块内指向同一图片的不同引用仅建立一条关联。"""
    first_chunk, second_chunk = uuid.uuid4(), uuid.uuid4()
    same_figure, other_figure = uuid.uuid4(), uuid.uuid4()
    made = ingest_figures.links_of(
        [_chunk("docx-1", "docx-2", "docx-3"), _chunk("docx-2")],
        [first_chunk, second_chunk],
        {
            "docx-1": same_figure,
            "docx-2": same_figure,
            "docx-3": other_figure,
        },
    )
    assert made == [
        (first_chunk, same_figure, 0),
        (first_chunk, other_figure, 1),
        (second_chunk, same_figure, 0),
    ]
