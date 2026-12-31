"""提供表格类文件（xlsx / xlsm / csv）的输入解码器。"""

from dataclasses import dataclass

from ai_assistant.apps.chat.services.perception.ports import AsText, Decoded
from ai_assistant.apps.chat.services.perception.tables import (
    TABLE_SUFFIXES,
    parse_table_file,
    summary_of,
    to_text,
)


@dataclass(frozen=True)
class TableDecoder:
    """将表格文件内容解码为文本表示。"""

    @property
    def name(self) -> str:
        """返回解码器注册名称。"""
        return "table"

    @property
    def suffixes(self) -> tuple[str, ...]:
        """返回受支持的表格文件后缀列表。"""
        return TABLE_SUFFIXES

    @property
    def media_types(self) -> tuple[str, ...]:
        """返回受支持的媒体类型列表。"""
        return ()

    def decode(self, raw: bytes, filename: str) -> Decoded:
        """将表格文件字节解码为文本内容对象。

        Args: raw, filename。
        """
        table = parse_table_file(filename, raw)
        return AsText(
            text=to_text(table),
            is_truncated=table.is_truncated,
            summary=summary_of(table),
        )
