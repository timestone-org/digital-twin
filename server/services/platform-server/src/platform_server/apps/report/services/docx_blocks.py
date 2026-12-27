"""Word 扩展富文本块与行内标记渲染辅助。"""

import base64
import io
import re
from collections.abc import Mapping

from docx.document import Document as WordDocument
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Cm, Emu, Pt, RGBColor
from docx.text.paragraph import Paragraph
from docx.text.run import Run
from PIL import Image, UnidentifiedImageError

from platform_server.apps.report.schemas.document import (
    DocumentMark,
    DocumentNode,
)
from platform_server.apps.report.services.asset_service import (
    MAX_IMAGE_BYTES,
    extract_asset_key,
    validate_image_bytes,
)
from platform_server.apps.report.services.docx_layout import (
    normalize_text_color,
)
from platform_server.apps.report.services.ooxml import (
    append_property,
    sanitize_xml_text,
)
from platform_server.apps.report.services.typography import (
    set_font_family,
    set_font_size,
)

# WordprocessingML 命名空间
_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_EMU_PER_PX = 9525  # 像素到 EMU 换算系数
_DATA_IMAGE = re.compile(  # 受控 data URI 图片匹配模式
    r"^data:image/(png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$",
    re.IGNORECASE,
)


def content_width_emu(document: WordDocument) -> int:
    """计算当前文档正文可用宽度（EMU）。Args: document。"""
    section = document.sections[0]
    page_width = int(
        Cm(21) if section.page_width is None else section.page_width
    )
    left_margin = int(
        Cm(3.18) if section.left_margin is None else section.left_margin
    )
    right_margin = int(
        Cm(3.18) if section.right_margin is None else section.right_margin
    )
    return max(int(Cm(5)), page_width - left_margin - right_margin)


def resolve_image_bytes(src: str, images: Mapping[str, bytes]) -> bytes | None:
    """从预取图片或受控数据地址读取并校验图片字节。Args: src, images。"""
    asset_key = extract_asset_key(src)
    if asset_key is not None and asset_key in images:
        return images[asset_key]
    match = _DATA_IMAGE.fullmatch(src.strip())
    if match is None:
        return None
    raw_b64 = match.group(2)
    if len(raw_b64) > MAX_IMAGE_BYTES * 2:
        return None
    try:
        payload = base64.b64decode(raw_b64, validate=True)
        validate_image_bytes(payload)
        return payload
    except Exception:
        return None


def _target_width_emu(
    payload: bytes, width_attr: object, max_width_emu: int
) -> int:
    """按宽度属性与上限计算目标图片宽度。

    Args: payload, width_attr, max_width_emu。
    """
    if isinstance(width_attr, (int, float)) and not isinstance(
        width_attr, bool
    ):
        wanted = int(float(width_attr) * _EMU_PER_PX)
        if wanted > 0:
            return min(max_width_emu, wanted)
    if isinstance(width_attr, str):
        text = width_attr.strip().lower()
        if text.endswith("%"):
            number = text[:-1].strip()
            if number.replace(".", "", 1).isdigit():
                pct = max(5.0, min(100.0, float(number))) / 100.0
                return int(max_width_emu * pct)
        cleaned = text.removesuffix("px")
        if cleaned.replace(".", "", 1).isdigit():
            return min(max_width_emu, int(float(cleaned) * _EMU_PER_PX))
    try:
        with Image.open(io.BytesIO(payload)) as img:
            return min(max_width_emu, max(int(Cm(2)), img.width * _EMU_PER_PX))
    except (UnidentifiedImageError, OSError):
        return min(max_width_emu, int(Cm(12)))


def add_image_paragraph(
    paragraph: Paragraph,
    node: DocumentNode,
    images: Mapping[str, bytes],
    max_width_emu: int,
) -> bool:
    """向段落写入已校验图片。Args: paragraph, node, images, max_width_emu。"""
    src = node.attrs.get("src")
    if not isinstance(src, str) or not src.strip():
        return False
    payload = resolve_image_bytes(src, images)
    if payload is None:
        return False
    width_emu = _target_width_emu(
        payload, node.attrs.get("width"), max_width_emu
    )
    align = node.attrs.get("nodeAlign") or node.attrs.get("textAlign")
    if align == "left":
        paragraph.alignment = WD_ALIGN_PARAGRAPH.LEFT
    elif align == "right":
        paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    else:
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.line_spacing = 1.0
    run = paragraph.add_run()
    run.add_picture(io.BytesIO(payload), width=Emu(width_emu))
    return True


def add_horizontal_rule(paragraph: Paragraph) -> None:
    """在段落中写入水平分割线。Args: paragraph。"""
    paragraph.paragraph_format.space_before = Pt(4)
    paragraph.paragraph_format.space_after = Pt(8)
    append_property(
        paragraph,
        "pPr",
        f'<w:pBdr xmlns:w="{_W_NS}">'
        '<w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/>'
        "</w:pBdr>",
        "_p",
    )


def style_blockquote(paragraph: Paragraph) -> None:
    """为段落应用引用块样式。Args: paragraph。"""
    paragraph.paragraph_format.left_indent = Cm(0.6)
    paragraph.paragraph_format.space_before = Pt(3)
    paragraph.paragraph_format.space_after = Pt(6)
    append_property(
        paragraph,
        "pPr",
        f'<w:pBdr xmlns:w="{_W_NS}">'
        '<w:left w:val="single" w:sz="18" w:space="8" w:color="4A7EC7"/>'
        "</w:pBdr>",
        "_p",
    )
    append_property(
        paragraph,
        "pPr",
        f'<w:shd xmlns:w="{_W_NS}" w:val="clear" '
        'w:color="auto" w:fill="F5F7FA"/>',
        "_p",
    )


def write_code_block(paragraph: Paragraph, node: DocumentNode) -> None:
    """向段落写入保留换行的代码块内容。Args: paragraph, node。"""
    text = "".join(
        child.text or "" for child in node.content if child.type == "text"
    ) or (node.text or "")
    paragraph.paragraph_format.left_indent = Cm(0.35)
    paragraph.paragraph_format.right_indent = Cm(0.35)
    paragraph.paragraph_format.space_before = Pt(4)
    paragraph.paragraph_format.space_after = Pt(8)
    append_property(
        paragraph,
        "pPr",
        f'<w:pBdr xmlns:w="{_W_NS}">'
        '<w:top w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/>'
        '<w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/>'
        '<w:left w:val="single" w:sz="4" w:space="6" w:color="CBD5E1"/>'
        '<w:right w:val="single" w:sz="4" w:space="6" w:color="CBD5E1"/>'
        "</w:pBdr>",
        "_p",
    )
    append_property(
        paragraph,
        "pPr",
        f'<w:shd xmlns:w="{_W_NS}" w:val="clear" '
        'w:color="auto" w:fill="F3F4F6"/>',
        "_p",
    )
    for index, line in enumerate(sanitize_xml_text(text).split("\n")):
        if index > 0:
            paragraph.add_run().add_break()
        run = paragraph.add_run(line)
        set_font_family(run.font, "Consolas")
        set_font_size(run.font, 9.5)


def _apply_run_shading(run: Run, hex_color: str | None) -> None:
    """为文本片段应用底纹颜色。Args: run, hex_color。"""
    if not hex_color:
        return
    append_property(
        run,
        "rPr",
        f'<w:shd xmlns:w="{_W_NS}" w:val="clear" w:color="auto" '
        f'w:fill="{hex_color}"/>',
        "_r",
    )


def _apply_text_style_extras(run: Run, mark: DocumentMark) -> None:
    """为文本片段应用扩展文字样式。Args: run, mark。"""
    bg = mark.attrs.get("backgroundColor")
    if isinstance(bg, str):
        _apply_run_shading(run, normalize_text_color(bg))
    spacing = mark.attrs.get("letterSpacing") or mark.attrs.get("spacing")
    if not isinstance(spacing, str):
        return
    cleaned = spacing.strip().lower().removesuffix("px").removesuffix("pt")
    if cleaned.replace(".", "", 1).replace("-", "", 1).isdigit():
        twips = max(-40, min(400, round(float(cleaned) * 15)))
        append_property(
            run,
            "rPr",
            f'<w:spacing xmlns:w="{_W_NS}" w:val="{twips}"/>',
            "_r",
        )


def apply_extra_marks(run: Run, mark: DocumentMark) -> None:
    """应用高亮、代码、链接与文字扩展标记。Args: run, mark。"""
    if mark.type == "highlight":
        color = mark.attrs.get("color")
        hex_color = (
            normalize_text_color(color) if isinstance(color, str) else "FEF08A"
        )
        _apply_run_shading(run, hex_color)
    elif mark.type == "code":
        set_font_family(run.font, "Consolas")
        _apply_run_shading(run, "EEF2F6")
    elif mark.type == "link":
        run.underline = True
        if run.font.color.rgb is None:
            run.font.color.rgb = RGBColor(0x1D, 0x4E, 0xD8)
    elif mark.type == "textStyle":
        _apply_text_style_extras(run, mark)


def inline_special_text(node: DocumentNode) -> str | None:
    """将特殊行内节点转换为显示文本。Args: node。"""
    if node.type == "datetime":
        raw = node.attrs.get("text") or node.attrs.get("date")
        return str(raw) if raw is not None else ""
    if node.type == "tag":
        raw = node.attrs.get("text") or node.text or ""
        return f"[{raw}]" if raw else ""
    if node.type == "optionBox":
        checked = bool(node.attrs.get("checked"))
        label = node.attrs.get("label") or node.attrs.get("text") or ""
        return f"{'☑' if checked else '☐'} {label}".strip()
    return None
