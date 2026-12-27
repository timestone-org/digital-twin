"""提供受限的 Word 文档校验与结构化导入能力，并汇报格式损失。"""

import io
import re
import xml.etree.ElementTree as ET
import zipfile
import zlib
from dataclasses import dataclass
from typing import cast

from docx import Document
from docx.document import Document as WordDocument
from docx.enum.section import WD_ORIENT
from docx.oxml.ns import qn
from docx.styles.style import ParagraphStyle
from docx.table import Table
from docx.text.hyperlink import Hyperlink
from docx.text.paragraph import Paragraph
from docx.text.run import Run

from platform_server.apps.report.schemas.document import (
    DocumentNode,
    Margins,
    PageSettings,
)
from platform_server.apps.report.schemas.jobs import ImportResultOut
from platform_server.apps.report.services.docx_import_defaults import (
    DocumentDefaults,
    document_defaults,
)
from platform_server.apps.report.services.docx_import_styles import (
    paragraph_attrs,
    run_marks,
)
from platform_server.apps.report.services.docx_tables import import_table
from platform_server.apps.report.services.ooxml import XmlElement

MAX_IMPORT_BYTES = 10 * 1024 * 1024  # 导入文件大小上限（字节）
MAX_EXPANDED_BYTES = 50 * 1024 * 1024  # 解压后总体积上限（字节）
MAX_ENTRIES = 2000  # 压缩包条目数上限
MAX_RELATIONSHIP_BYTES = 1024 * 1024  # 单个关系表体积上限（字节）
EMU_PER_CM = 360000  # 厘米到 EMU 换算系数
_CHUNK_SIZE = 65_536  # 读取分块大小（字节）
_MAX_HEADING_LEVEL = 6  # 支持的最大标题层级
_HEADING_EN = re.compile(r"Heading\s+([1-9]\d*)")  # 英文标题样式匹配
_HEADING_ZH = re.compile(r"标题\s*([1-9]\d*)")  # 中文标题样式匹配
_MIN_CONTENT_CM = 1.1  # 正文最小可用宽度（厘米）
# 允许的压缩方式
_ALLOWED_ZIP_METHODS = frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})


class WordImportInvalid(ValueError):
    """表示可向用户直接展示的 Word 导入校验错误。"""


def _read_bounded_entry(
    archive: zipfile.ZipFile,
    entry: zipfile.ZipInfo,
    *,
    max_bytes: int,
    overflow_message: str,
) -> bytes:
    """有界读取压缩包内单个条目并校验完整性。

    Args: archive, entry, max_bytes, overflow_message。
    """
    if entry.compress_type not in _ALLOWED_ZIP_METHODS:
        raise WordImportInvalid("Word 压缩格式不受支持")
    if entry.file_size > max_bytes:
        raise WordImportInvalid(overflow_message)
    chunks = bytearray()
    try:
        with archive.open(entry) as stream:
            while chunk := stream.read(_CHUNK_SIZE):
                chunks.extend(chunk)
                if len(chunks) > max_bytes:
                    raise WordImportInvalid(overflow_message)
            decompressor = getattr(stream, "_decompressor", None)
            if decompressor is not None and (
                not getattr(decompressor, "eof", True)
                or bool(getattr(decompressor, "unconsumed_tail", b""))
            ):
                raise WordImportInvalid("Word 压缩包条目体积声明与内容不符")
    except (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError) as error:
        raise WordImportInvalid("Word 压缩包已损坏或包含异常数据") from error
    return bytes(chunks)


@dataclass(frozen=True)
class _InspectedArchive:
    """一次打开 Word 压缩包校验并提取的元数据与关键部件。"""

    names: tuple[str, ...]
    document_xml: bytes
    relationships: tuple[bytes, ...]


def _inspect_archive(payload: bytes) -> _InspectedArchive:
    """一次打开 Word 压缩包完成安全校验并提取关键部件。Args: payload。"""
    if len(payload) > MAX_IMPORT_BYTES:
        raise WordImportInvalid("Word 文件超过 10 MB")
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        entries = archive.infolist()
        if (
            len(entries) > MAX_ENTRIES
            or sum(entry.file_size for entry in entries) > MAX_EXPANDED_BYTES
        ):
            raise WordImportInvalid("Word 解压后体积超过上限")
        total_read = 0
        content_types: bytes | None = None
        document_xml: bytes | None = None
        relationships: list[bytes] = []
        names: list[str] = []
        for entry in entries:
            names.append(entry.filename)
            is_rels = entry.filename.endswith(".rels")
            limit = (
                min(MAX_RELATIONSHIP_BYTES, MAX_EXPANDED_BYTES - total_read)
                if is_rels
                else MAX_EXPANDED_BYTES - total_read
            )
            data = _read_bounded_entry(
                archive,
                entry,
                max_bytes=limit,
                overflow_message=(
                    "Word 关系表超过大小上限"
                    if is_rels
                    else "Word 解压后体积超过上限"
                ),
            )
            total_read += len(data)
            if entry.filename == "[Content_Types].xml":
                content_types = data
            elif entry.filename == "word/document.xml":
                document_xml = data
            elif is_rels:
                relationships.append(data)
    if document_xml is None:
        raise WordImportInvalid("不是有效的 Word 文档")
    if any(
        name.casefold().endswith("vbaproject.bin")
        or "/activex/" in name.casefold()
        for name in names
    ):
        raise WordImportInvalid("不支持带宏或主动内容的 Word 文档")
    if content_types is not None and b"macroenabled" in content_types.lower():
        raise WordImportInvalid("不支持带宏的 Word 文档")
    return _InspectedArchive(
        names=tuple(names),
        document_xml=document_xml,
        relationships=tuple(relationships),
    )


def validate_archive(payload: bytes) -> None:
    """校验 Word 压缩包体积与安全性，拒绝宏与主动内容。Args: payload。"""
    _inspect_archive(payload)


def import_docx(payload: bytes) -> ImportResultOut:
    """将 Word 转换为报告文档结构、页面设置与损失提示。Args: payload。"""
    inspected = _inspect_archive(payload)
    dropped = _package_warnings(inspected)
    document = Document(io.BytesIO(payload))
    defaults = document_defaults(document)
    converter = _Converter(dropped, defaults)
    content: list[DocumentNode] = []
    for block in document.iter_inner_content():
        content.extend(converter.blocks(block))
    if len(document.sections) > 1:
        dropped.append("多节页面设置仅保留第一节")
    if document.inline_shapes:
        dropped.append(f"图片或图表 {len(document.inline_shapes)} 个未导入")
    return ImportResultOut(
        doc_json=DocumentNode(type="doc", content=content),
        page_json=_page(document, defaults),
        dropped=list(dict.fromkeys(dropped)),
    )


def _clamp(value: float, low: float, high: float) -> float:
    """将数值限制在闭区间内。Args: value, low, high。"""
    return min(high, max(low, value))


def _fit_margin_pair(
    first: float, second: float, span: float
) -> tuple[float, float]:
    """保持导入页边距之和留出正文最小可用范围。Args: first, second, span。"""
    limit = max(0.0, span - _MIN_CONTENT_CM)
    total = first + second
    if total <= limit or total <= 0:
        return first, second
    scale = limit / total
    return round(first * scale, 4), round(second * scale, 4)


def _page(document: WordDocument, defaults: DocumentDefaults) -> PageSettings:
    """从文档首节提取页面设置与默认字体。Args: document, defaults。"""
    section = document.sections[0]
    width_cm = _clamp(
        float(section.page_width or 7560000) / EMU_PER_CM, 5.0, 60.0
    )
    height_cm = _clamp(
        float(section.page_height or 10692000) / EMU_PER_CM, 5.0, 60.0
    )
    is_landscape = section.orientation == WD_ORIENT.LANDSCAPE
    eff_width, eff_height = (
        (max(width_cm, height_cm), min(width_cm, height_cm))
        if is_landscape
        else (width_cm, height_cm)
    )
    raw_margins = {
        side: round(
            _clamp(
                float(getattr(section, f"{side}_margin") or 0) / EMU_PER_CM,
                0.0,
                10.0,
            ),
            4,
        )
        for side in ("top", "bottom", "left", "right")
    }
    left, right = _fit_margin_pair(
        raw_margins["left"], raw_margins["right"], eff_width
    )
    top, bottom = _fit_margin_pair(
        raw_margins["top"], raw_margins["bottom"], eff_height
    )
    margins = Margins(top=top, bottom=bottom, left=left, right=right)
    try:
        normal = document.styles["Normal"]
    except KeyError:
        normal = None
    font = normal.font if isinstance(normal, ParagraphStyle) else None
    size = (font.size if font else None) or defaults.font.size
    raw_font = (font.name if font else None) or defaults.font.name or "宋体"
    cleaned_font = raw_font.strip()[:128] or "宋体"
    header = "\n".join(item.text for item in section.header.paragraphs)[:1000]
    footer = "\n".join(item.text for item in section.footer.paragraphs)[:1000]
    return PageSettings(
        size="custom",
        width_cm=width_cm,
        height_cm=height_cm,
        orientation="landscape" if is_landscape else "portrait",
        margins_cm=margins,
        header=header,
        footer=footer,
        font_family=cleaned_font,
        font_size_pt=_clamp(size.pt, 6.0, 72.0) if size is not None else 12.0,
    )


def _has_page_break_before(paragraph: Paragraph) -> bool:
    """判断段落是否配置段前分页。Args: paragraph。"""
    p_el = cast(XmlElement, vars(paragraph)["_p"])
    p_pr = p_el.find(qn("w:pPr"))
    if p_pr is None:
        return False
    node = p_pr.find(qn("w:pageBreakBefore"))
    if node is None:
        return False
    value = node.attrib.get(qn("w:val"), "1").casefold()
    return value not in ("0", "false")


def _run_has_page_break(run: Run) -> bool:
    """判断文本片段是否包含分页符。Args: run。"""
    r_el = cast(XmlElement, vars(run)["_r"])
    for br in r_el.iter(qn("w:br")):
        if br.attrib.get(qn("w:type")) == "page":
            return True
    return False


def _outline_heading_level(paragraph: Paragraph) -> int | None:
    """提取段落的大纲标题层级。Args: paragraph。"""
    p_el = cast(XmlElement, vars(paragraph)["_p"])
    p_pr = p_el.find(qn("w:pPr"))
    if p_pr is None:
        return None
    outline = p_pr.find(qn("w:outlineLvl"))
    if outline is None:
        return None
    raw = outline.attrib.get(qn("w:val"), "")
    if raw.isdigit():
        level = int(raw) + 1
        if 1 <= level <= _MAX_HEADING_LEVEL:
            return level
    return None


class _Converter:
    """单次导入会话的内容转换器，共享损失提示清单。"""

    def __init__(self, warnings: list[str], defaults: DocumentDefaults) -> None:
        """初始化导入转换器。Args: warnings, defaults。"""
        self.warnings = warnings
        self.defaults = defaults

    def block(self, block: Paragraph | Table) -> DocumentNode:
        """转换单个段落或表格块。Args: block。"""
        if isinstance(block, Paragraph):
            return self.paragraph(block)
        self.warnings.append(
            "表格列宽、边框、底纹、单元格留白与行高采用报告样式，请核对版式"
        )
        return import_table(block, self.block)

    def blocks(self, block: Paragraph | Table) -> list[DocumentNode]:
        """转换单个内容块并保留分页语义。Args: block。"""
        if isinstance(block, Table):
            return [self.block(block)]
        out: list[DocumentNode] = []
        if _has_page_break_before(block):
            out.append(DocumentNode(type="pageBreak"))
        has_inline_break = any(
            isinstance(item, Run) and _run_has_page_break(item)
            for item in block.iter_inner_content()
        )
        node = self.paragraph(block)
        if node.content or not has_inline_break:
            out.append(node)
        if has_inline_break:
            out.append(DocumentNode(type="pageBreak"))
        return out

    def paragraph(self, paragraph: Paragraph) -> DocumentNode:
        """转换段落为标题或普通段落节点。Args: paragraph。"""
        content: list[DocumentNode] = []
        for inline in paragraph.iter_inner_content():
            if isinstance(inline, Hyperlink):
                self.warnings.append("超链接已转为普通文本，未复制外部关系")
                for run in inline.runs:
                    content.extend(self.run(run, paragraph))
            else:
                content.extend(self.run(inline, paragraph))
        attrs = paragraph_attrs(paragraph, self.warnings, self.defaults)
        style_name = (
            (paragraph.style.name or "") if paragraph.style is not None else ""
        )
        if style_name.startswith("List"):
            self.warnings.append("列表自动编号转为普通段落")
        level = _heading_level(style_name, paragraph)
        if level is not None:
            attrs["level"] = level
        return DocumentNode(
            type="heading" if level is not None else "paragraph",
            attrs=attrs,
            content=content,
        )

    def run(self, run: Run, paragraph: Paragraph) -> list[DocumentNode]:
        """转换文本片段为带格式的文本及换行节点。Args: run, paragraph。"""
        marks = run_marks(run, paragraph, self.warnings, self.defaults)
        content: list[DocumentNode] = []
        for index, text in enumerate(run.text.split("\n")):
            if index:
                content.append(DocumentNode(type="hardBreak"))
            if text:
                content.append(
                    DocumentNode(type="text", text=text, marks=marks)
                )
        return content


def _heading_level(style_name: str, paragraph: Paragraph) -> int | None:
    """解析段落对应的标题层级。Args: style_name, paragraph。"""
    trimmed = style_name.strip()
    match = _HEADING_EN.fullmatch(trimmed) or _HEADING_ZH.fullmatch(trimmed)
    if match:
        return min(_MAX_HEADING_LEVEL, int(match.group(1)))
    return _outline_heading_level(paragraph)


def _element(name: bytes) -> re.Pattern[bytes]:
    """构造完整元素名匹配模式。Args: name。"""
    return re.compile(rb"<" + name + rb"[\s/>]")


_ELEMENT_WARNINGS: tuple[tuple[re.Pattern[bytes], str], ...] = (  # 需提示元素
    (_element(b"w:numPr"), "列表自动编号转为普通段落"),
    (_element(b"w:fldChar"), "动态域已转为当前显示文本，自动更新未保留"),
    (
        _element(b"w:fldSimple"),
        "简单域的自动更新及复杂内容未导入，请核对显示文本",
    ),
    (_element(b"w:drawing"), "图片、图表及绘图对象未导入"),
    (_element(b"w:pict"), "形状、文本框及旧式绘图未导入"),
    (_element(b"m:oMath"), "Word 公式未导入"),
    (_element(b"w:sdt"), "内容控件未导入，请核对控件内文字"),
    (_element(b"w:bookmarkStart"), "书签与交叉引用关系未保留"),
    (_element(b"w:ins"), "修订标记未导入，请核对修订内容"),
    (_element(b"w:del"), "修订标记未导入，请核对修订内容"),
)


def _package_warnings(archive: _InspectedArchive) -> list[str]:
    """扫描文档包结构并收集未导入内容提示。Args: archive。"""
    warnings: list[str] = []
    if any(
        name.startswith(("word/footnotes", "word/endnotes", "word/comments"))
        for name in archive.names
    ):
        warnings.append("脚注、尾注及批注未导入")
    if any(
        name.startswith(("word/header", "word/footer"))
        for name in archive.names
    ):
        warnings.append("页眉页脚仅保留文字，原有格式、域和图形需重新设置")
    for marker, message in _ELEMENT_WARNINGS:
        if marker.search(archive.document_xml):
            warnings.append(message)
    for relationship_xml in archive.relationships:
        warnings.extend(_relationship_warnings(relationship_xml))
    return warnings


def _relationship_warnings(payload: bytes) -> list[str]:
    """校验并收集关系表中的外部引用提示。Args: payload。"""
    scan = payload.replace(b"\x00", b"").upper()
    if b"<!DOCTYPE" in scan or b"<!ENTITY" in scan:
        raise WordImportInvalid("Word 关系表包含不安全 XML 声明")
    root = ET.fromstring(payload)  # noqa: S314  # 有界且已拒绝 DTD 与 ENTITY
    warnings: list[str] = []
    for relation in root:
        if relation.attrib.get("TargetMode", "").casefold() != "external":
            continue
        kind = relation.attrib.get("Type", "")
        warnings.append(
            "超链接已转为普通文本，未复制外部关系"
            if kind.endswith("/hyperlink")
            else "外部图片、模板或其他关系未导入，未访问外部地址"
        )
    return warnings
