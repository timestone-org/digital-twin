"""验证解析器与切块器注册表满足协议及唯一性契约。"""

from knowledge_server.apps.knowledge.services.chunking import (
    CHUNKERS,
    DEFAULT_CHUNKER,
    Chunker,
    chunker_names,
)
from knowledge_server.apps.knowledge.services.parsing import (
    BLOCK_KINDS,
    PARSERS,
    DocumentParser,
    ExternalParserBackend,
    MineruBackend,
    ParserBackend,
    accepted_suffixes,
)

EXTERNAL = (MineruBackend(base_url="http://mineru:8000"),)  # 示例外部解析器


def test_every_parser_satisfies_the_protocol() -> None:
    """验证全部内置解析器满足文档解析协议。"""
    for one in PARSERS:
        assert isinstance(one, DocumentParser), one


def test_every_external_backend_satisfies_the_protocol() -> None:
    """验证全部外部解析器满足外部解析协议。"""
    for one in EXTERNAL:
        assert isinstance(one, ExternalParserBackend), one


def test_both_lanes_satisfy_the_shared_backend_protocol() -> None:
    """验证内置与外部解析器均满足公共后端协议。"""
    for one in (*PARSERS, *EXTERNAL):
        assert isinstance(one, ParserBackend), one


def test_no_backend_name_is_used_twice_across_the_two_lanes() -> None:
    """验证内置与外部解析器名称互不重复。"""
    names = [one.name for one in (*PARSERS, *EXTERNAL)]
    assert len(names) == len(set(names))


def test_every_chunker_satisfies_the_protocol() -> None:
    """验证全部注册切块器满足切块协议。"""
    for one in CHUNKERS:
        assert isinstance(one, Chunker), one


def test_every_parser_declares_at_least_one_suffix() -> None:
    """验证每个内置解析器至少声明一个文件后缀。"""
    for one in PARSERS:
        assert one.suffixes, one.name


def test_every_parser_declares_at_least_one_media_type() -> None:
    """验证每个内置解析器至少声明一个媒体类型。"""
    for one in PARSERS:
        assert one.media_types, one.name


def test_no_two_parsers_claim_the_same_suffix() -> None:
    """验证不同内置解析器不认领同一文件后缀。"""
    seen: dict[str, str] = {}
    clashes: list[str] = []
    for parser in PARSERS:
        for suffix in parser.suffixes:
            if suffix in seen:
                clashes.append(f"{suffix}: {seen[suffix]} 与 {parser.name}")
            seen[suffix] = parser.name
    assert clashes == []


def test_the_default_chunker_is_actually_registered() -> None:
    """验证默认切块器名称已存在于注册表中。"""
    assert DEFAULT_CHUNKER in chunker_names()


def test_block_kinds_stay_a_closed_set() -> None:
    """验证文档块类型集合保持既定闭合范围。"""
    assert BLOCK_KINDS == (
        "heading",
        "paragraph",
        "table_row",
        "list_item",
        "caption",
        "figure",
    )


def test_the_accept_list_is_what_gets_sent_to_the_browser() -> None:
    """验证对外可接受后缀名单覆盖全部可用后端。"""
    assert set(accepted_suffixes(EXTERNAL)) == {
        one for backend in (*PARSERS, *EXTERNAL) for one in backend.suffixes
    }
