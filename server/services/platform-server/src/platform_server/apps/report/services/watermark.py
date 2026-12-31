"""提供 Word 文本水印 XML 片段的生成能力。"""

from xml.sax.saxutils import escape, quoteattr

from platform_server.apps.report.schemas.document import Watermark
from platform_server.apps.report.services.ooxml import sanitize_xml_text
from platform_server.apps.report.services.typography import clean_font_family

_SHAPE = (  # 水印形状模板定义
    '<v:shapetype id="_x0000_t136" coordsize="21600,21600"'
    ' o:spt="136" adj="10800" path="m@7,l@8,m@5,21600l@6,21600e">'
    "<v:formulas>"
    '<v:f eqn="sum #0 0 10800"/>'
    '<v:f eqn="prod #0 2 1"/>'
    '<v:f eqn="sum 21600 0 @1"/>'
    '<v:f eqn="sum 0 0 @2"/>'
    '<v:f eqn="sum 21600 0 @3"/>'
    '<v:f eqn="if @0 @3 0"/>'
    '<v:f eqn="if @0 21600 @1"/>'
    '<v:f eqn="if @0 0 @2"/>'
    '<v:f eqn="if @0 @4 21600"/>'
    '<v:f eqn="mid @5 @6"/>'
    '<v:f eqn="mid @8 @5"/>'
    '<v:f eqn="mid @7 @8"/>'
    '<v:f eqn="mid @6 @7"/>'
    '<v:f eqn="sum @6 0 @5"/>'
    "</v:formulas>"
    '<v:path textpathok="t" o:connecttype="custom"'
    ' o:connectlocs="@9,0;@10,10800;@11,21600;@12,10800" '
    'o:connectangles="270,180,90,0"/>'
    '<v:textpath on="t" fitshape="t"/>'
    "<v:handles>"
    '<v:h position="#0,bottomRight" xrange="6629,14971"/>'
    "</v:handles>"
    '<o:lock v:ext="edit" text="t" shapetype="t"/>'
    "</v:shapetype>"
)
_MAX_WATERMARK_WIDTH_PT = 520.0  # 水印最大宽度（磅）
_MIN_WATERMARK_WIDTH_PT = 120.0  # 水印最小宽度（磅）
_ASCII_MAX = 127  # ASCII 字符编码上界


def watermark_xml(watermark: Watermark, font_family: str = "SimSun") -> str:
    """生成居中且不超出页面宽度的文本水印 XML。Args: watermark, font_family。"""
    text = sanitize_xml_text(watermark.text)
    visual_units = sum(1.0 if ord(ch) > _ASCII_MAX else 0.6 for ch in text)
    width_pt = min(
        _MAX_WATERMARK_WIDTH_PT,
        max(_MIN_WATERMARK_WIDTH_PT, watermark.font_size_pt * visual_units),
    )
    font = escape(clean_font_family(font_family))
    style = (
        "position:absolute;margin-left:0;margin-top:0;"
        f"width:{width_pt:.1f}pt;"
        f"height:{watermark.font_size_pt * 1.5:.1f}pt;"
        f"rotation:{watermark.rotation};z-index:-251654144;"
        "mso-position-horizontal:center;"
        "mso-position-horizontal-relative:margin;"
        "mso-position-vertical:center;"
        "mso-position-vertical-relative:margin"
    )
    return (
        '<w:pict xmlns:w="http://schemas.openxmlformats.org/'
        'wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml" '
        'xmlns:o="urn:schemas-microsoft-com:office:office">'
        f'{_SHAPE}<v:shape id="ReportWatermark" type="#_x0000_t136" '
        f'style={quoteattr(style)} fillcolor="silver" stroked="f">'
        '<v:fill opacity="0.2"/><v:textpath '
        f'style="font-family:{font};font-size:1pt" '
        f"string={quoteattr(text)}/>"
        "</v:shape></w:pict>"
    )
