"""管理本地解析后端注册表，并按原件匹配本地或外部解析后端。"""

from knowledge_server.apps.knowledge.services.parsing.office import (
    PptxParser,
    XlsxParser,
)
from knowledge_server.apps.knowledge.services.parsing.ports import (
    DocumentParser,
    ExternalParserBackend,
    ParsedDocument,
    ParserBackend,
    RawItem,
    UnsupportedRawItem,
)
from knowledge_server.apps.knowledge.services.parsing.text import TextParser
from knowledge_server.apps.knowledge.services.parsing.word import DocxParser

PARSERS: tuple[DocumentParser, ...] = (  # 已注册的本地解析后端
    TextParser(),
    DocxParser(),
    XlsxParser(),
    PptxParser(),
)


def _accepts(backend: ParserBackend, raw: RawItem) -> bool:
    """判断后端是否支持原件文件名后缀。

    Args: backend, raw。
    """
    return raw.filename.lower().endswith(backend.suffixes)


def accepted_suffixes(
    external: tuple[ExternalParserBackend, ...],
    parsers: tuple[DocumentParser, ...] = PARSERS,
) -> tuple[str, ...]:
    """汇总本地与外部后端支持的文件后缀列表并去重。

    Args: external, parsers。
    """
    seen: list[str] = []
    for backend in (*parsers, *external):
        seen.extend(one for one in backend.suffixes if one not in seen)
    return tuple(seen)


def external_for(
    raw: RawItem, external: tuple[ExternalParserBackend, ...]
) -> ExternalParserBackend | None:
    """按后缀与媒体类型匹配外部解析后端，未命中返回空。

    Args: raw, external。
    """
    for backend in external:
        if _accepts(backend, raw):
            return backend
    for backend in external:
        if raw.media_type in backend.media_types:
            return backend
    return None


def parser_for(
    raw: RawItem, parsers: tuple[DocumentParser, ...] = PARSERS
) -> DocumentParser:
    """按后缀与媒体类型匹配本地解析后端，未命中时抛出异常。

    Args: raw, parsers。
    """
    for parser in parsers:
        if _accepts(parser, raw):
            return parser
    for parser in parsers:
        if raw.media_type in parser.media_types:
            return parser
    raise UnsupportedRawItem(
        f"认不出 {raw.filename} 是什么格式。这套部署收："
        f"{'、'.join(accepted_suffixes((), parsers))}"
    )


def parse_local(
    raw: RawItem, parsers: tuple[DocumentParser, ...] = PARSERS
) -> ParsedDocument:
    """选择匹配的本地解析后端并解析原件。

    Args: raw, parsers。
    """
    return parser_for(raw, parsers).parse(raw)
