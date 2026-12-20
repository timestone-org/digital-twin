"""验证本地与外部解析后端的分派、接收后缀汇总及异常契约（ADR-0043）。"""

from dataclasses import dataclass, field

import pytest

from knowledge_server.apps.knowledge.services.parsing import (
    PARSERS,
    Block,
    DocumentParser,
    ExternalParseFailed,
    ExternalParserBackend,
    Locator,
    ParsedDocument,
    ParserBackend,
    RawItem,
    accepted_suffixes,
    external_for,
)
from knowledge_server.apps.knowledge.services.parsing.text import TextParser


@dataclass(frozen=True)
class FakeRemote:
    """返回固定文本块的测试外部解析后端。"""

    name: str = "fake-remote"
    suffixes: tuple[str, ...] = (".pdf",)
    media_types: tuple[str, ...] = ("application/pdf",)
    blocks: tuple[Block, ...] = field(default_factory=tuple)

    async def parse_remote(
        self, raw: RawItem, timeout_s: float
    ) -> ParsedDocument:
        """返回带定位信息的解析块序列。Args: raw, timeout_s。"""
        assert timeout_s > 0
        return ParsedDocument(
            title=raw.filename,
            blocks=self.blocks
            or (
                Block(
                    kind="paragraph",
                    text=raw.filename,
                    locator=Locator(page=1),
                ),
            ),
        )


def _raw(name: str, media_type: str = "") -> RawItem:
    """构造测试用原件。Args: name, media_type。"""
    return RawItem(filename=name, media_type=media_type, content=b"body")


def test_nothing_is_picked_when_no_external_backend_is_configured() -> None:
    """验证未配置外部后端时不返回任何匹配项。"""
    assert external_for(_raw("图纸.pdf"), ()) is None


def test_a_configured_external_backend_is_picked_by_suffix() -> None:
    """验证外部后端可按文件后缀被选中。"""
    picked = external_for(_raw("图纸.pdf"), (FakeRemote(),))
    assert picked is not None
    assert picked.name == "fake-remote"


def test_media_type_is_only_the_external_fallback() -> None:
    """验证外部后端分派仅在无后缀时回退匹配媒体类型。"""
    assert external_for(_raw("没有后缀"), (FakeRemote(),)) is None
    picked = external_for(_raw("没有后缀", "application/pdf"), (FakeRemote(),))
    assert picked is not None


def test_an_external_backend_that_claims_nothing_is_never_picked() -> None:
    """验证未声明任何格式支持的外部后端不会被选中。"""
    empty = FakeRemote(name="空", suffixes=(), media_types=())
    assert external_for(_raw("图纸.pdf"), (empty,)) is None


def test_the_accept_list_covers_both_lanes() -> None:
    """验证受支持后缀列表同时汇总本地与外部后端。"""
    names = accepted_suffixes(PARSERS, (FakeRemote(),))
    assert ".pdf" in names
    assert ".docx" in names


def test_the_accept_list_never_repeats_a_suffix() -> None:
    """验证受支持后缀列表不包含重复项。"""
    overlap = FakeRemote(name="重叠", suffixes=(".docx", ".pdf"))
    names = accepted_suffixes(PARSERS, (overlap,))
    assert len(names) == len(set(names))


def test_pdf_stays_absent_while_no_external_backend_is_connected() -> None:
    """验证未接入外部后端时受支持列表不包含 PDF。"""
    assert ".pdf" not in accepted_suffixes(())


def test_both_lanes_satisfy_the_shared_backend_protocol() -> None:
    """验证本地与外部解析后端均满足统一协议。"""
    for one in (*PARSERS, FakeRemote()):
        assert isinstance(one, ParserBackend), one


def test_the_two_lanes_are_not_interchangeable() -> None:
    """验证本地与外部解析后端协议彼此不可互换。"""
    assert not isinstance(TextParser(), ExternalParserBackend)
    assert not isinstance(FakeRemote(), DocumentParser)


async def test_an_external_backend_must_produce_located_blocks() -> None:
    """验证外部解析后端产出包含定位信息的文本块。"""
    made = await FakeRemote().parse_remote(_raw("图纸.pdf"), 1.0)
    assert made.blocks[0].locator.page == 1


def test_the_external_failure_type_is_part_of_the_port() -> None:
    """验证外部解析失败使用统一领域异常类型。"""
    with pytest.raises(ExternalParseFailed):
        raise ExternalParseFailed("上游 502")
