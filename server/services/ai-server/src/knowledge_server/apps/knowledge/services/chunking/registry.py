"""维护文档切分器注册表，并提供按名称查询切分器的能力。"""

from knowledge_server.apps.knowledge.services.chunking.ports import Chunker
from knowledge_server.apps.knowledge.services.chunking.rows import RowChunker
from knowledge_server.apps.knowledge.services.chunking.structural import (
    StructuralChunker,
)
from knowledge_server.apps.knowledge.services.chunking.window import (
    FixedWindowChunker,
)

CHUNKERS: tuple[Chunker, ...] = (  # 已注册切分器列表（首项为默认）
    StructuralChunker(),
    RowChunker(),
    FixedWindowChunker(),
)

DEFAULT_CHUNKER = "structural"  # 默认切分器名称


class UnknownChunker(LookupError):
    """表示请求的切分器名称未在注册表中找到。"""


def chunker_names(
    chunkers: tuple[Chunker, ...] = CHUNKERS,
) -> tuple[str, ...]:
    """返回已注册切分器的名称列表。

    Args: chunkers。
    """
    return tuple(one.name for one in chunkers)


def chunker_for(name: str, chunkers: tuple[Chunker, ...] = CHUNKERS) -> Chunker:
    """按名称获取已注册的切分器实例。

    Args: name（空串取默认值）, chunkers。
    """
    wanted = name or DEFAULT_CHUNKER
    for one in chunkers:
        if one.name == wanted:
            return one
    raise UnknownChunker(
        f"没有叫 {wanted} 的切法。这套部署装了："
        f"{'、'.join(chunker_names(chunkers))}"
    )
