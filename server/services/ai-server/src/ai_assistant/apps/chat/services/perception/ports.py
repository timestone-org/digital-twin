"""定义输入感知层的解码结果类型、异常与解码器协议。"""

from dataclasses import dataclass
from typing import Protocol, runtime_checkable


@dataclass(frozen=True)
class AsText:
    """表示解码后的文本结果及截断状态。"""

    text: str
    is_truncated: bool
    summary: str = ""


@dataclass(frozen=True)
class AsImage:
    """表示解码后的图片 data URI 与媒体类型。"""

    data_uri: str
    media_type: str


Decoded = AsText | AsImage


class UnsupportedInput(ValueError):
    """表示输入内容或格式不被解码器支持。"""


@runtime_checkable
class InputDecoder(Protocol):
    """定义单类输入解码器的统一协议。"""

    @property
    def name(self) -> str:
        """返回解码器注册名称。"""
        ...

    @property
    def suffixes(self) -> tuple[str, ...]:
        """返回受支持的文件后缀列表。"""
        ...

    @property
    def media_types(self) -> tuple[str, ...]:
        """返回受支持的媒体类型列表。"""
        ...

    def decode(self, raw: bytes, filename: str) -> Decoded:
        """将原始输入字节解码为文本或图片结果。

        Args: raw, filename。
        """
        ...
