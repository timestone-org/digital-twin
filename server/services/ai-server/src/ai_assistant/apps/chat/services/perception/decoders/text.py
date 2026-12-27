"""提供纯文本类文件的输入解码器。"""

from dataclasses import dataclass

from ai_assistant.apps.chat.services.perception.ports import AsText, Decoded
from ai_assistant.apps.chat.services.perception.tables import (
    TEXT_SUFFIXES,
    parse_text_file,
    summary_of,
    to_text,
)


@dataclass(frozen=True)
class TextDecoder:
    """将纯文本文件内容解码为文本表示。"""

    @property
    def name(self) -> str:
        """返回解码器注册名称。"""
        return "text"

    @property
    def suffixes(self) -> tuple[str, ...]:
        """返回受支持的纯文本文件后缀列表。"""
        return TEXT_SUFFIXES

    @property
    def media_types(self) -> tuple[str, ...]:
        """返回受支持的媒体类型列表。"""
        return ()

    def decode(self, raw: bytes, filename: str) -> Decoded:
        """将纯文本文件字节解码为文本内容对象。

        Args: raw, filename。
        """
        del filename
        table = parse_text_file(raw)
        return AsText(
            text=to_text(table),
            is_truncated=table.is_truncated,
            summary=summary_of(table),
        )
