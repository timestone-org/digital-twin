"""原生 DrawingML 折线、柱状与饼图生成。"""

from math import ceil
from xml.sax.saxutils import escape

from docx.document import Document
from docx.opc.part import Part
from docx.oxml import parse_xml

from platform_server.apps.report.schemas.preview import ChartSeries, NodeValue
from platform_server.apps.report.services.aggregation import decimal_value
from platform_server.apps.report.services.chart_theme import (
    AXIS_TEXT_COLOR,
    CHART_HEIGHT_EMU,
    GRID_COLOR,
    series_color,
)
from platform_server.apps.report.services.ooxml import (
    append_xml,
    sanitize_xml_text,
)
from platform_server.apps.report.services.typography import clean_font_family

# 图表 XML 命名空间。
C_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart"
# 绘图主 XML 命名空间。
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
# 文档关系 XML 命名空间。
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
CHART_CONTENT_TYPE = (  # 图表部件内容类型
    "application/vnd.openxmlformats-officedocument.drawingml.chart+xml"
)
CHART_REL = f"{R_NS}/chart"  # 图表关系类型
_CAT_AXIS = 101  # 类目轴标识
_VAL_AXIS = 102  # 数值轴标识


def _number_format(decimals: int | None) -> str:
    """生成数值轴格式代码。Args: decimals。"""
    if decimals is None:
        return "General"
    if decimals <= 0:
        return "0"
    return "0." + "0" * min(12, decimals)


def _points(values: list[str | None], *, is_positive_only: bool = False) -> str:
    """生成序列数据点 XML 片段。Args: values, is_positive_only。"""
    return "".join(
        f'<c:pt idx="{index}"><c:v>{number}</c:v></c:pt>'
        for index, value in enumerate(values)
        if (number := decimal_value(value)) is not None
        and (not is_positive_only or number > 0)
    )


def _categories(categories: list[str]) -> str:
    """生成类目轴标签 XML 片段。Args: categories。"""
    names = "".join(
        f'<c:pt idx="{index}"><c:v>'
        f"{escape(sanitize_xml_text(name))}</c:v></c:pt>"
        for index, name in enumerate(categories)
    )
    return (
        f'<c:cat><c:strLit><c:ptCount val="{len(categories)}"/>'
        f"{names}</c:strLit></c:cat>"
    )


def _values(
    values: list[str | None],
    format_code: str = "General",
    *,
    is_positive_only: bool = False,
) -> str:
    """生成数值序列 XML 片段。Args: values, format_code, is_positive_only。"""
    safe_format = escape(sanitize_xml_text(format_code))
    return (
        f"<c:val><c:numLit><c:formatCode>{safe_format}</c:formatCode>"
        f'<c:ptCount val="{len(values)}"/>'
        f"{_points(values, is_positive_only=is_positive_only)}"
        "</c:numLit></c:val>"
    )


def _fill(color: str) -> str:
    """生成纯色填充 XML 片段。Args: color。"""
    return f'<a:solidFill><a:srgbClr val="{color}"/></a:solidFill>'


def _series_xml(
    series: ChartSeries,
    index: int,
    categories: list[str],
    kind: str,
    format_code: str,
) -> str:
    """生成单条图表序列 XML 片段。

    Args: series, index, categories, kind, format_code。
    """
    color = series_color(index)
    shape = (
        f'<c:spPr>{_fill(color)}<a:ln w="19050">{_fill(color)}</a:ln></c:spPr>'
    )
    smooth = '<c:smooth val="0"/>' if kind != "bar" else ""
    marker = (
        '<c:marker><c:symbol val="none"/></c:marker>' if kind != "bar" else ""
    )
    return (
        f'<c:ser><c:idx val="{index}"/><c:order val="{index}"/>'
        f"<c:tx><c:v>{escape(sanitize_xml_text(series.name))}</c:v></c:tx>"
        f"{shape}{marker}"
        f"{_categories(categories)}{_values(series.values, format_code)}"
        f"{smooth}</c:ser>"
    )


def _pie_xml(
    series: ChartSeries, categories: list[str], format_code: str
) -> str:
    """生成饼图绘图区 XML 片段。Args: series, categories, format_code。"""
    has_positive = any(
        (number := decimal_value(raw)) is not None and number > 0
        for raw in series.values
    )
    if not has_positive:
        raise ValueError("饼图没有大于 0 的有效数据")
    slices = "".join(
        f'<c:dPt><c:idx val="{index}"/><c:bubble3D val="0"/>'
        f'<c:spPr>{_fill(series_color(index))}<a:ln w="9525">'
        f'{_fill("FFFFFF")}</a:ln></c:spPr></c:dPt>'
        for index in range(len(categories))
    )
    labels = (
        '<c:dLbls><c:dLblPos val="outEnd"/>'
        '<c:showLegendKey val="0"/><c:showVal val="0"/>'
        '<c:showCatName val="0"/><c:showSerName val="0"/>'
        '<c:showPercent val="1"/><c:showBubbleSize val="0"/></c:dLbls>'
    )
    return (
        '<c:pieChart><c:varyColors val="1"/><c:ser><c:idx val="0"/>'
        f'<c:order val="0"/><c:tx><c:v>'
        f"{escape(sanitize_xml_text(series.name))}</c:v></c:tx>"
        f"{slices}{labels}{_categories(categories)}"
        f"{_values(series.values, format_code, is_positive_only=True)}"
        '</c:ser><c:firstSliceAng val="0"/></c:pieChart>'
    )


def _plot_xml(node: NodeValue, format_code: str) -> str:
    """按图表类型生成绘图区 XML 片段。Args: node, format_code。"""
    if node.kind == "pie":
        return _pie_xml(node.series[0], node.categories, format_code)
    series_xml = "".join(
        _series_xml(series, index, node.categories, node.kind, format_code)
        for index, series in enumerate(node.series)
    )
    kind = "barChart" if node.kind == "bar" else "lineChart"
    direction = '<c:barDir val="col"/>' if node.kind == "bar" else ""
    grouping = "clustered" if node.kind == "bar" else "standard"
    count = len(node.categories)
    return (
        f'<c:{kind}>{direction}<c:grouping val="{grouping}"/>{series_xml}'
        f'<c:axId val="{_CAT_AXIS}"/><c:axId val="{_VAL_AXIS}"/></c:{kind}>'
        f'{_axis("catAx", _CAT_AXIS, _VAL_AXIS, "b", count, "General")}'
        f'{_axis("valAx", _VAL_AXIS, _CAT_AXIS, "l", count, format_code)}'
    )


def has_legend(node: NodeValue) -> bool:
    """判断图表是否需要显示图例。Args: node。"""
    return node.kind == "pie" or len(node.series) > 1


def chart_xml(
    node: NodeValue,
    *,
    decimals: int | None = None,
    font_family: str = "Noto Sans CJK SC",
) -> bytes:
    """构造图表 XML 字节内容。Args: node, decimals, font_family。"""
    if not node.categories or not node.series:
        raise ValueError("图表没有有效数据")
    format_code = _number_format(decimals)
    font = escape(clean_font_family(font_family))
    legend = (
        '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>'
        if has_legend(node)
        else ""
    )
    xml = (
        f'<c:chartSpace xmlns:c="{C_NS}" xmlns:a="{A_NS}"><c:chart>'
        '<c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>'
        f"{_plot_xml(node, format_code)}</c:plotArea>{legend}"
        '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/>'
        f'</c:chart><c:spPr>{_fill("FFFFFF")}<a:ln><a:noFill/></a:ln></c:spPr>'
        '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900">'
        f"{_fill(AXIS_TEXT_COLOR)}"
        f'<a:latin typeface="{font}"/>'
        f'<a:ea typeface="{font}"/>'
        '</a:defRPr></a:pPr><a:endParaRPr lang="zh-CN"/>'
        "</a:p></c:txPr></c:chartSpace>"
    )
    payload = xml.encode()
    try:
        parse_xml(payload)
    except SyntaxError as error:
        raise ValueError("图表 XML 格式无效") from error
    return payload


def _axis(
    kind: str,
    axis_id: int,
    cross_id: int,
    position: str,
    count: int,
    format_code: str,
) -> str:
    """生成坐标轴 XML 片段。

    Args: kind, axis_id, cross_id, position, count, format_code。
    """
    step = max(1, ceil(count / 6))
    category = (
        f'<c:tickLblSkip val="{step}"/><c:tickMarkSkip val="{step}"/>'
        if kind == "catAx"
        else ""
    )
    grid = (
        f'<c:majorGridlines><c:spPr><a:ln w="6350">{_fill(GRID_COLOR)}'
        "</a:ln></c:spPr></c:majorGridlines>"
        if kind == "valAx"
        else ""
    )
    return (
        f'<c:{kind}><c:axId val="{axis_id}"/><c:scaling>'
        '<c:orientation val="minMax"/></c:scaling>'
        f'<c:delete val="0"/><c:axPos val="{position}"/>{grid}'
        f'<c:numFmt formatCode="{escape(format_code)}" sourceLinked="0"/>'
        '<c:majorTickMark val="none"/><c:minorTickMark val="none"/>'
        '<c:tickLblPos val="nextTo"/>'
        f'<c:spPr><a:ln w="6350">{_fill(GRID_COLOR)}</a:ln></c:spPr>'
        f'<c:crossAx val="{cross_id}"/><c:crosses val="autoZero"/>'
        f"{category}</c:{kind}>"
    )


def add_chart(
    document: Document,
    node: NodeValue,
    *,
    decimals: int | None = None,
    font_family: str = "Noto Sans CJK SC",
) -> None:
    """将图表部件内联添加到文档中。

    Args: document, node, decimals, font_family。
    """
    package = document.part.package
    if package is None:
        raise ValueError("文档缺少 OPC 包")
    part = Part(
        package.next_partname("/word/charts/chart%d.xml"),
        CHART_CONTENT_TYPE,
        chart_xml(node, decimals=decimals, font_family=font_family),
        package,
    )
    relation = document.part.relate_to(part, CHART_REL)
    drawing_id = len(document.inline_shapes) + 1
    width = (
        int(document.sections[0].page_width or 7_560_000)
        - int(document.sections[0].left_margin or 0)
        - int(document.sections[0].right_margin or 0)
    )
    xml = (
        "<w:drawing "
        'xmlns:w="http://schemas.openxmlformats.org/'
        'wordprocessingml/2006/main" '
        'xmlns:wp="http://schemas.openxmlformats.org/'
        'drawingml/2006/wordprocessingDrawing" '
        f'xmlns:a="{A_NS}" xmlns:c="{C_NS}" xmlns:r="{R_NS}">'
        f'<wp:inline><wp:extent cx="{width}" cy="{CHART_HEIGHT_EMU}"/>'
        f'<wp:docPr id="{drawing_id}" name="Report chart {drawing_id}"/>'
        f'<a:graphic><a:graphicData uri="{C_NS}"><c:chart r:id="{relation}"/>'
        "</a:graphicData></a:graphic></wp:inline></w:drawing>"
    )
    paragraph = document.add_paragraph()
    paragraph.paragraph_format.line_spacing = 1.0
    paragraph.paragraph_format.keep_together = True
    append_xml(paragraph.add_run(), xml)
