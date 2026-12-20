"""提供基于文件内容识别的图片格式校验与 data URI 解码能力。"""

import base64
import binascii
from dataclasses import dataclass

from ai_assistant.apps.chat.services.perception.ports import (
    AsImage,
    Decoded,
    UnsupportedInput,
)
from ai_assistant.settings import MAX_IMAGE_CHARS

_PNG = b"\x89PNG\r\n\x1a\n"  # PNG 文件魔数
_JPEG = b"\xff\xd8\xff"  # JPEG 文件魔数
_RIFF = b"RIFF"  # RIFF 容器头标识
_WEBP = b"WEBP"  # WebP 格式标识

_SVG_HEADS = (b"<svg", b"<?xml")  # SVG 文件起始标识


@dataclass(frozen=True)
class ImageDecoder:
    """将受支持的图片字节解码为模型可用的图片内容。"""

    @property
    def name(self) -> str:
        """返回解码器注册名称。"""
        return "image"

    @property
    def suffixes(self) -> tuple[str, ...]:
        """返回受支持的图片文件后缀列表。"""
        return (".png", ".jpg", ".jpeg", ".webp")

    @property
    def media_types(self) -> tuple[str, ...]:
        """返回受支持的图片媒体类型列表。"""
        return ("image/png", "image/jpeg", "image/webp")

    def decode(self, raw: bytes, filename: str) -> Decoded:
        """识别图片格式并将其编码为图片内容对象。

        Args: raw, filename（用于错误提示）。
        """
        media_type = _sniff(raw, filename)
        encoded = base64.b64encode(raw).decode("ascii")
        uri = f"data:{media_type};base64,{encoded}"
        if len(uri) > MAX_IMAGE_CHARS:
            over = (len(uri) - MAX_IMAGE_CHARS) // 1024
            raise UnsupportedInput(
                f"{filename} 太大了，超出上限约 {over} KB；"
                "把图缩小一点或截一小块再贴"
            )
        return AsImage(data_uri=uri, media_type=media_type)


def check_data_uri(uri: str, at: str) -> str:
    """校验图片 data URI 的大小、编码与真实媒体类型。

    Args: uri, at（用于定位出错图片）。
    """
    if len(uri) > MAX_IMAGE_CHARS:
        over = (len(uri) - MAX_IMAGE_CHARS) // 1024
        raise UnsupportedInput(f"{at} 太大了，超出上限约 {over} KB")
    head, _, encoded = uri.partition(",")
    if not head.startswith("data:") or not head.endswith(";base64"):
        raise UnsupportedInput(f"{at} 不是一个 base64 的 data URI")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as error:
        raise UnsupportedInput(f"{at} 的内容不是合法的 base64") from error
    return _sniff(raw, at)


def normalised_data_uri(uri: str, at: str) -> str:
    """校验图片 data URI 并按识别结果规范化媒体类型。

    Args: uri, at（用于定位出错图片）。
    """
    media_type = check_data_uri(uri, at)
    return f"data:{media_type};base64,{uri.partition(',')[2]}"


def _sniff(raw: bytes, filename: str) -> str:
    """根据字节头识别图片媒体类型，不支持时抛出异常。

    Args: raw, filename。
    """
    head = raw[:16]
    if head.startswith(_PNG):
        return "image/png"
    if head.startswith(_JPEG):
        return "image/jpeg"
    if head.startswith(_RIFF) and _WEBP in head:
        return "image/webp"
    if any(head.lstrip().startswith(one) for one in _SVG_HEADS):
        raise UnsupportedInput(
            f"{filename} 是 SVG，这里不收：SVG 能内嵌脚本，"
            "而它要在界面上渲染。导成 PNG 再贴"
        )
    raise UnsupportedInput(
        f"{filename} 认不出是哪种图片。只收 PNG / JPEG / WebP"
        "（判的是文件内容，改后缀不作数）"
    )
