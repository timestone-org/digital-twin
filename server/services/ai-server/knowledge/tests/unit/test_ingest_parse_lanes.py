"""验证摄取管线在本地与外部解析通道之间的路由及失败转换契约（ADR-0043）。"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import pytest

from knowledge_server.apps.knowledge.services.embedding import NullEmbedder
from knowledge_server.apps.knowledge.services.indexing import build_indexes
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestDeps,
    IngestFailed,
    _parsed,
)
from knowledge_server.apps.knowledge.services.parsing import (
    Block,
    ExternalParseFailed,
    ExternalParserBackend,
    Locator,
    ParsedDocument,
    RawItem,
)


@dataclass(frozen=True)
class _Remote:
    """模拟外部解析后端行为的测试替身。"""

    name: str = "fake-remote"
    suffixes: tuple[str, ...] = (".pdf",)
    media_types: tuple[str, ...] = ("application/pdf",)
    fails: str = ""

    async def parse_remote(
        self, raw: RawItem, timeout_s: float
    ) -> ParsedDocument:
        """按故障配置模拟外部解析返回或异常。

        Args: raw, timeout_s。
        """
        if self.fails == "hangs":
            await asyncio.sleep(timeout_s * 100)
        if self.fails == "upstream":
            raise ExternalParseFailed("外部解析服务回了 502")
        return ParsedDocument(
            title=raw.filename,
            blocks=(
                Block(
                    kind="paragraph",
                    text="外部解出来的",
                    locator=Locator(page=1),
                ),
            ),
        )


def _deps(
    pool: ThreadPoolExecutor,
    external: tuple[ExternalParserBackend, ...] = (),
    external_timeout_s: float = 30.0,
) -> IngestDeps:
    """构造摄取解析依赖集合。

    Args: pool, external, external_timeout_s。
    """
    return IngestDeps(
        sources=(),
        embedder=NullEmbedder(),
        indexes=build_indexes(dimensions=4),
        pool=pool,
        store=None,
        parse_timeout_s=30.0,
        external_parsers=lambda: external,
        external_parse_timeout_s=external_timeout_s,
    )


@pytest.fixture
def pool() -> ThreadPoolExecutor:
    """提供用于测试的执行器夹具。"""
    with ThreadPoolExecutor(max_workers=1) as made:
        yield made


async def test_the_local_lane_runs_when_nothing_external_is_connected(
    pool: ThreadPoolExecutor,
) -> None:
    """验证未接入外部解析器时由本地通道完成解析。

    Args: pool。
    """
    raw = RawItem(filename="手册.md", media_type="", content=b"# a\n\nbody\n")
    made = await _parsed(_deps(pool), raw)
    assert made.blocks[0].kind == "heading"


async def test_an_unknown_format_fails_by_name(
    pool: ThreadPoolExecutor,
) -> None:
    """验证未知文件格式以包含文件名的失败结果拒绝。

    Args: pool。
    """
    raw = RawItem(filename="图纸.pdf", media_type="", content=b"%PDF")
    with pytest.raises(IngestFailed, match=r"图纸\.pdf"):
        await _parsed(_deps(pool), raw)


async def test_a_connected_external_backend_takes_the_format_over(
    pool: ThreadPoolExecutor,
) -> None:
    """验证已接入外部解析器接管其声明支持的格式。

    Args: pool。
    """
    raw = RawItem(filename="图纸.pdf", media_type="", content=b"%PDF")
    made = await _parsed(_deps(pool, (_Remote(),)), raw)
    assert made.blocks[0].text == "外部解出来的"


async def test_a_hung_external_backend_becomes_a_failed_document(
    pool: ThreadPoolExecutor,
) -> None:
    """验证外部解析超时会转换为文档摄取失败。

    Args: pool。
    """
    raw = RawItem(filename="图纸.pdf", media_type="", content=b"%PDF")
    deps = _deps(pool, (_Remote(fails="hangs"),), external_timeout_s=0.05)
    with pytest.raises(IngestFailed, match="fake-remote"):
        await _parsed(deps, raw)


async def test_an_upstream_error_becomes_a_failed_document(
    pool: ThreadPoolExecutor,
) -> None:
    """验证外部解析上游错误会转换为文档摄取失败。

    Args: pool。
    """
    raw = RawItem(filename="图纸.pdf", media_type="", content=b"%PDF")
    deps = _deps(pool, (_Remote(fails="upstream"),))
    with pytest.raises(IngestFailed, match="502"):
        await _parsed(deps, raw)


async def test_the_external_backend_is_skipped_for_formats_it_declines(
    pool: ThreadPoolExecutor,
) -> None:
    """验证外部解析器忽略其未声明支持的格式并交由本地解析。

    Args: pool。
    """
    raw = RawItem(filename="手册.md", media_type="", content=b"# a\n")
    made = await _parsed(_deps(pool, (_Remote(),)), raw)
    assert made.blocks[0].kind == "heading"
