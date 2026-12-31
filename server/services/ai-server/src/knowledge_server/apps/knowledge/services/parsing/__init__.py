"""文档解析包对外导出，定义原件解析接口与路由入口。"""

from knowledge_server.apps.knowledge.services.parsing.mineru import (
    MINERU_KIND,
    MineruBackend,
)
from knowledge_server.apps.knowledge.services.parsing.ports import (
    BLOCK_KINDS,
    Block,
    BlockKind,
    DocumentParser,
    ExternalParseFailed,
    ExternalParserBackend,
    Figure,
    Locator,
    ParsedDocument,
    ParserBackend,
    RawItem,
    UnsupportedRawItem,
)
from knowledge_server.apps.knowledge.services.parsing.registry import (
    PARSERS,
    accepted_suffixes,
    external_for,
    parse_local,
    parser_for,
)

__all__ = [
    "BLOCK_KINDS",
    "MINERU_KIND",
    "PARSERS",
    "Block",
    "BlockKind",
    "DocumentParser",
    "ExternalParseFailed",
    "ExternalParserBackend",
    "Figure",
    "Locator",
    "MineruBackend",
    "ParsedDocument",
    "ParserBackend",
    "RawItem",
    "UnsupportedRawItem",
    "accepted_suffixes",
    "external_for",
    "parse_local",
    "parser_for",
]
