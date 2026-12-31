"""提供编辑器段落排版属性与 CSS 颜色到 Word 格式的转换能力。"""

import math
import re

from docx.shared import Pt
from docx.text.paragraph import Paragraph
from pydantic import JsonValue

from platform_server.apps.report.schemas.document import DocumentNode

PIXELS_TO_POINTS = 0.75  # 像素到磅换算系数
DEFAULT_FONT_POINTS = 12  # 默认字号（磅）
INDENT_SIZE = 2  # 单级缩进字符数
# 长度值与单位匹配模式
_LENGTH = re.compile(r"^(-?\d+(?:\.\d+)?)(pt|px|cm|mm)?$", re.IGNORECASE)
# 长度单位到磅换算系数
_UNIT_POINTS = {"pt": 1.0, "px": 0.75, "cm": 72 / 2.54, "mm": 72 / 25.4}
MAX_COLOR_CHANNEL = 255  # RGB 颜色通道最大值
_RGB = re.compile(  # RGB/RGBA 颜色匹配模式
    r"^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(1(?:\.0+)?))?\s*\)$",
    re.IGNORECASE,
)
_NAMED_COLORS: dict[str, str] = {  # 常见 CSS 颜色名到十六进制映射
    "black": "000000",
    "white": "FFFFFF",
    "red": "FF0000",
    "green": "008000",
    "blue": "0000FF",
    "yellow": "FFFF00",
    "orange": "FFA500",
    "purple": "800080",
    "gray": "808080",
    "grey": "808080",
    "silver": "C0C0C0",
    "navy": "000080",
    "teal": "008080",
}


def normalize_text_color(value: str) -> str | None:
    """将不透明 CSS 颜色规范化为六位大写十六进制。Args: value。"""
    color = value.strip()
    lower = color.casefold()
    if not color or lower in ("transparent", "inherit", "initial"):
        return None
    if lower in _NAMED_COLORS:
        return _NAMED_COLORS[lower]
    if re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        return color[1:].upper()
    if re.fullmatch(r"#[0-9a-fA-F]{3}", color):
        return "".join(character * 2 for character in color[1:]).upper()
    return _rgb_to_hex(color)


def _rgb_to_hex(color: str) -> str | None:
    """将不透明 RGB/RGBA 颜色字符串转换为十六进制。Args: color。"""
    match = _RGB.fullmatch(color)
    if match is None or (
        color.lower().startswith("rgba") and match.group(4) is None
    ):
        return None
    channels = [int(match.group(index)) for index in (1, 2, 3)]
    if any(channel > MAX_COLOR_CHANNEL for channel in channels):
        return None
    return "".join(f"{channel:02X}" for channel in channels)


def _number(value: JsonValue) -> float | None:
    """校验并转换有限数值。Args: value。"""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value) if math.isfinite(value) else None
    return None


def _spacing_points(value: JsonValue) -> float | None:
    """将间距值换算为非负磅值。Args: value。"""
    numeric = _number(value)
    if numeric is not None:
        return max(0.0, numeric * PIXELS_TO_POINTS)
    if not isinstance(value, str):
        return None
    match = _LENGTH.fullmatch(value.strip())
    if match is None:
        return None
    amount = float(match.group(1))
    if not math.isfinite(amount):
        return None
    unit = (match.group(2) or "px").lower()
    return max(0.0, amount * _UNIT_POINTS[unit])


def apply_paragraph_layout(paragraph: Paragraph, node: DocumentNode) -> None:
    """向段落应用缩进、段间距与行距设置。Args: paragraph, node。"""
    formatting = paragraph.paragraph_format
    for name, target in (
        ("leftIndentPt", "left_indent"),
        ("rightIndentPt", "right_indent"),
        ("firstLineIndentPt", "first_line_indent"),
    ):
        points = _number(node.attrs.get(name))
        if points is not None:
            setattr(formatting, target, Pt(points))
    if _number(node.attrs.get("firstLineIndentPt")) is None:
        _native_indent(paragraph, node)
    margin = node.attrs.get("margin")
    if isinstance(margin, dict):
        for source, target in (
            ("top", "space_before"),
            ("bottom", "space_after"),
        ):
            points = _spacing_points(margin.get(source))
            if points is not None:
                setattr(formatting, target, Pt(points))
    _line_height(paragraph, node.attrs.get("lineHeight"))


def _native_indent(paragraph: Paragraph, node: DocumentNode) -> None:
    """根据缩进级别设置段落首行缩进。Args: paragraph, node。"""
    level = _number(node.attrs.get("indent"))
    unit = node.attrs.get("indentUnit") or "em"
    if level is None or not isinstance(unit, str):
        return
    style = paragraph.style
    font_size = style.font.size if style is not None else None
    multiplier = (
        (font_size.pt if font_size is not None else DEFAULT_FONT_POINTS)
        if unit == "em"
        else _UNIT_POINTS.get(unit)
    )
    if multiplier is not None:
        paragraph.paragraph_format.first_line_indent = Pt(
            level * INDENT_SIZE * multiplier
        )


def _line_height(paragraph: Paragraph, value: JsonValue) -> None:
    """解析并设置段落行高。Args: paragraph, value。"""
    multiple = _number(value)
    if multiple is not None and multiple > 0:
        paragraph.paragraph_format.line_spacing = multiple
        return
    if not isinstance(value, str):
        return
    match = _LENGTH.fullmatch(value.strip())
    if match is None:
        return
    number = float(match.group(1))
    unit = match.group(2)
    if number <= 0 or not math.isfinite(number):
        return
    paragraph.paragraph_format.line_spacing = (
        Pt(number * _UNIT_POINTS[unit.lower()]) if unit else number
    )
