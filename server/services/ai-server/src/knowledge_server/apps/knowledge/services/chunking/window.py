"""提供按容量窗口与重叠长度切分文档的定长切分器。"""

from dataclasses import dataclass

from knowledge_server.apps.knowledge.services.chunking.ports import (
    Chunk,
    ChunkLimits,
)
from knowledge_server.apps.knowledge.services.chunking.sentences import (
    fitting_chars,
)
from knowledge_server.apps.knowledge.services.chunking.structural import (
    path_label,
)
from knowledge_server.apps.knowledge.services.chunking.tokens import estimated
from knowledge_server.apps.knowledge.services.parsing import ParsedDocument


@dataclass(frozen=True)
class FixedWindowChunker:
    """按固定容量窗口与重叠步长切分文档的切分器。"""

    name: str = "window"

    def split(
        self, document: ParsedDocument, limits: ChunkLimits
    ) -> tuple[Chunk, ...]:
        """将文档全文按窗口容量与重叠步长切分为检索块序列。

        Args: document, limits。
        """
        if not document.blocks:
            return ()
        text = "\n".join(one.text for one in document.blocks)
        first = document.blocks[0].locator
        max_chars = fitting_chars(text, limits.max_tokens)
        step = max(1, max_chars - max(0, limits.overlap_chars))
        made: list[Chunk] = []
        for start in range(0, len(text), step):
            body = text[start : start + max_chars]
            if not body.strip():
                continue
            body = body[: fitting_chars(body, limits.max_tokens)]
            made.append(
                Chunk(
                    ordinal=len(made),
                    text=body,
                    heading_path=path_label(first),
                    locator=first,
                    token_count=estimated(body),
                )
            )
            if start + max_chars >= len(text):
                break
        return tuple(made)
