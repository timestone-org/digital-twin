"""提供面向表格类文档的逐块切分器。"""

from dataclasses import dataclass

from knowledge_server.apps.knowledge.services.chunking.ports import (
    Chunk,
    ChunkLimits,
)
from knowledge_server.apps.knowledge.services.chunking.structural import (
    bounded_heading,
    sized_blocks,
)
from knowledge_server.apps.knowledge.services.chunking.tokens import estimated
from knowledge_server.apps.knowledge.services.parsing import ParsedDocument


@dataclass(frozen=True)
class RowChunker:
    """按文档块逐条生成检索块的切分器。"""

    name: str = "rows"

    def split(
        self, document: ParsedDocument, limits: ChunkLimits
    ) -> tuple[Chunk, ...]:
        """将文档逐块转换为检索块并跳过空块。

        Args: document, limits。
        """
        made: list[Chunk] = []
        for block in sized_blocks(document.blocks, limits.max_tokens):
            if not block.text.strip():
                continue
            heading = bounded_heading(block.locator.path, limits.max_tokens)
            text = f"{heading}\n{block.text}" if heading else block.text
            made.append(
                Chunk(
                    ordinal=len(made),
                    text=text,
                    heading_path=heading,
                    locator=block.locator,
                    token_count=estimated(text),
                    figure_refs=(block.figure_ref,) if block.figure_ref else (),
                )
            )
        return tuple(made)
