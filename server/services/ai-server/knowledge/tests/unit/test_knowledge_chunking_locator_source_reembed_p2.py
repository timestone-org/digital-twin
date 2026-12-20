"""验证知识分块边界、定位投影、平台来源校验、重叠约束与重嵌超时推导契约。"""

import uuid
from types import SimpleNamespace
from typing import cast

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.runtime_params import services as runtime_services
from ai_server.apps.runtime_params.schemas import Override
from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.models.chunk import HEADING_MAX_LENGTH
from knowledge_server.apps.knowledge.models.figure import CAPTION_MAX_LENGTH
from knowledge_server.apps.knowledge.schemas.chunk import ChunkWindowIn
from knowledge_server.apps.knowledge.schemas.source_config import (
    validate_source_config,
)
from knowledge_server.apps.knowledge.services import (
    chunk_service,
    ingest_figures,
)
from knowledge_server.apps.knowledge.services.chunking import (
    limits_for,
    oversized,
)
from knowledge_server.apps.knowledge.services.chunking.rows import RowChunker
from knowledge_server.apps.knowledge.services.chunking.structural import (
    StructuralChunker,
)
from knowledge_server.apps.knowledge.services.chunking.window import (
    FixedWindowChunker,
)
from knowledge_server.apps.knowledge.services.parsing import (
    Block,
    Figure,
    Locator,
    ParsedDocument,
)
from knowledge_server.apps.knowledge.services.parsing.markdown import (
    markdown_blocks,
)
from knowledge_server.apps.knowledge.services.reembedding_worker import (
    BATCH_TIMEOUT_S,
    LEASE_SECONDS,
    reembedding_timeouts,
)
from knowledge_server.apps.knowledge.services.sources import PlatformSource
from knowledge_server.settings import Settings as KnowledgeSettings
from lib.errors import ValidationFailed
from lib.testing import FakeObjectStore
from lib.utils.timeutils import utcnow


def _knowledge_settings() -> KnowledgeSettings:
    """构造测试用知识服务默认配置。"""
    return KnowledgeSettings(
        postgres_host="localhost",
        postgres_user="u",
        postgres_password=SecretStr("p"),
        postgres_db="db",
        redis_host="localhost",
        objectstore_endpoint="http://localhost:9000",
        objectstore_bucket="test-bucket",
        objectstore_access_key=SecretStr("test-access-key"),
        objectstore_secret_key=SecretStr("test-secret-key-1234"),
        edge_signing_secret=SecretStr("secret-key-for-tests-only-123456"),
        edge_service_key=SecretStr("service-key-for-tests-only-123456"),
    )


def test_long_heading_path_and_caption_respect_db_and_window_bounds() -> None:
    """验证超长标题路径遵守长度上限且不突破分块窗口限制。"""
    huge_heading = "长章节标题" * 160
    doc = ParsedDocument(
        title="长标题文档.md",
        blocks=(
            Block(
                kind="paragraph",
                text="正文内容需要保留在窗口内。" * 10,
                locator=Locator(path=(huge_heading, "子标题" * 40)),
            ),
        ),
    )
    limits = limits_for(512, 80, 120)
    for chunker in (StructuralChunker(), RowChunker(), FixedWindowChunker()):
        chunks = chunker.split(doc, limits)
        assert chunks
        assert oversized(chunks, limits) == ()
        for item in chunks:
            assert len(item.heading_path) <= HEADING_MAX_LENGTH
            assert item.text.strip() != ""


async def test_figure_caption_is_truncated_to_column_limit() -> None:
    """验证超长图片说明在持久化前被截断至长度上限。"""
    store = FakeObjectStore()
    fig = Figure(
        ref="fig-1",
        kind="image",
        content=b"\x89PNG\r\n\x1a\nfake",
        media_type="image/png",
        page=1,
        caption="图注说明" * 400,
    )
    doc = ParsedDocument(
        title="含图文档.pdf",
        blocks=(
            Block(
                kind="figure",
                text="图",
                locator=Locator(page=1),
                figure_ref="fig-1",
            ),
        ),
        figures=(fig,),
    )
    prepared = await ingest_figures.prepare_figures(
        store, (uuid.uuid4(), uuid.uuid4()), doc
    )
    assert len(prepared.rows) == 1
    assert len(prepared.rows[0].caption) == CAPTION_MAX_LENGTH


def test_empty_markdown_fence_and_blank_table_row_never_emit_empty_chunk() -> (
    None
):
    """验证空代码块与空白表格行不会产生空分块。"""
    markdown = "```\n```\n\n| A | B |\n| --- | --- |\n|   |   |\n"
    blocks = markdown_blocks(markdown, limit=100)
    doc = ParsedDocument(title="空块文档.md", blocks=tuple(blocks))
    limits = limits_for(512, 80, 120)
    chunks = StructuralChunker().split(doc, limits)
    assert all(item.text.strip() != "" for item in chunks)

    raw_doc = ParsedDocument(
        title="空白.txt",
        blocks=(Block(kind="paragraph", text="   ", locator=Locator()),),
    )
    assert StructuralChunker().split(raw_doc, limits) == ()


async def test_read_window_normalizes_single_page_end_and_computes_label(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证读取窗口对同页分块清空结束页码并生成可读标签。

    Args: monkeypatch。
    """
    base_id = uuid.uuid4()
    chunk_id = uuid.uuid4()
    part = SimpleNamespace(
        title="操作手册.pdf",
        heading="第 2 章",
        locator={
            "page": 4,
            "page_end": 4,
            "sheet": "",
            "row": None,
            "path": ["第 2 章"],
        },
        text="正文片段",
        total_chars=4,
    )

    async def _read_slice(*_args: object, **_kwargs: object) -> object:
        """返回预设的分块窗口测试对象。

        Args: _args, _kwargs。
        """
        return part

    monkeypatch.setattr(crud.chunk, "read_slice", _read_slice)
    out = await chunk_service.read_window(
        cast(AsyncSession, object()),
        base_id,
        chunk_id,
        ChunkWindowIn(offset=0, limit=100),
    )
    assert out.locator.page == 4
    assert out.locator.page_end is None
    assert out.locator.label == "第 4 页 · 第 2 章"


@pytest.mark.parametrize(
    "bad_path",
    [
        "/internal/v1/secret",
        "/api/v1/platform/../internal/secret",
        "/api/v1/platform/%2e%2e/internal/secret",
        "/api/v1/platform/dataset-tables/table-1/records",
    ],
)
async def test_platform_source_blocks_internal_traversal_and_cursor_paths(
    bad_path: str,
) -> None:
    """验证配置校验与来源发现均拒绝内部路径、穿越与游标路径。

    Args: bad_path。
    """
    with pytest.raises(ValidationFailed):
        validate_source_config("platform", {"path": bad_path})

    async with httpx.AsyncClient(
        base_url="http://platform",
        transport=httpx.MockTransport(
            lambda _request: (_ for _ in ()).throw(
                AssertionError("must not call upstream")
            )
        ),
    ) as client:
        source = PlatformSource(client=client, headers={})
        with pytest.raises(ValidationFailed):
            await source.discover({"path": bad_path}, None)


async def test_platform_source_discover_rejects_cursor_paginated_response() -> (
    None
):
    """验证平台来源发现拒绝返回游标分页形态的响应。"""
    async with httpx.AsyncClient(
        base_url="http://platform",
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(
                200,
                json={
                    "code": 0,
                    "data": {
                        "items": [{"row_id": "1"}],
                        "next": "cursor-2",
                        "has_more": True,
                    },
                },
            )
        ),
    ) as client:
        source = PlatformSource(client=client, headers={})
        with pytest.raises(ValidationFailed, match="游标"):
            await source.discover({"path": "/api/v1/platform/items"}, None)


def test_overlap_clamped_to_half_ceiling_and_validated_in_runtime_params() -> (
    None
):
    """验证分块重叠上限受限于半个有效窗口且保存参数时校验超限值。"""
    made = limits_for(512, 80, 9999)
    assert made.max_tokens == 460
    assert made.overlap_chars == 230

    defaults = _knowledge_settings()
    now = utcnow()
    with pytest.raises(ValidationFailed) as caught:
        runtime_services._apply(
            defaults,
            {
                "embedding_max_input_tokens": Override(
                    value=512, previous=512, actor="u1", username=None, time=now
                ),
                "chunk_overlap_chars": Override(
                    value=400, previous=120, actor="u1", username=None, time=now
                ),
            },
        )
    assert caught.value.details
    assert caught.value.details[0].field == "values.chunk_overlap_chars"


def test_reembedding_timeouts_scale_above_embedding_timeout() -> None:
    """验证重嵌批次超时与租约随向量化超时等比放大。"""
    default_batch, default_lease = reembedding_timeouts(20.0)
    assert default_batch == BATCH_TIMEOUT_S
    assert default_lease == LEASE_SECONDS

    long_batch, long_lease = reembedding_timeouts(300.0)
    assert long_batch > 300.0
    assert long_lease > long_batch
