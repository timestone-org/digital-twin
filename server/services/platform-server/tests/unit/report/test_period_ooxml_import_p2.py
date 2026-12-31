"""报告 today 窗口、XML 控制字符清理、图表降级与 Word 导入回归测试。"""

import io
from datetime import UTC, datetime
from typing import Protocol, cast
from zoneinfo import ZoneInfo

import pytest
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.shared import Cm

from platform_server.apps.report.schemas.common import Granularity
from platform_server.apps.report.schemas.document import (
    DocumentNode,
    PageSettings,
    Watermark,
)
from platform_server.apps.report.schemas.preview import (
    ChartSeries,
    NodeValue,
    PreviewOut,
)
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services import docx_builder
from platform_server.apps.report.services.document import validate_template
from platform_server.apps.report.services.docx_builder import build_docx
from platform_server.apps.report.services.docx_import import import_docx
from platform_server.apps.report.services.period import (
    WindowOptions,
    resolve_window,
)


@pytest.mark.parametrize(
    ("granularity", "period", "expected_since", "expected_until"),
    [
        (
            "day",
            "2026-03-15",
            "2026-03-14T16:00:00+00:00",
            "2026-03-15T16:00:00+00:00",
        ),
        (
            "month",
            "2026-03",
            "2026-03-30T16:00:00+00:00",
            "2026-03-31T16:00:00+00:00",
        ),
        (
            "quarter",
            "2026Q1",
            "2026-03-30T16:00:00+00:00",
            "2026-03-31T16:00:00+00:00",
        ),
        (
            "year",
            "2026",
            "2026-12-30T16:00:00+00:00",
            "2026-12-31T16:00:00+00:00",
        ),
    ],
)
def test_today_window_with_period_anchor_spans_final_calendar_day(
    granularity: Granularity,
    period: str,
    expected_since: str,
    expected_until: str,
) -> None:
    """验证报告期锚点下 today 窗口覆盖报告期最后一个自然日。

    Args: granularity, period, expected_since, expected_until。
    """
    zone = ZoneInfo("Asia/Shanghai")
    since, until = resolve_window(
        period,
        granularity,
        zone,
        WindowOptions(window="today"),
    )
    assert since.isoformat() == expected_since
    assert until.isoformat() == expected_until
    assert since < until


def test_today_window_with_latest_anchor_preserves_midnight_row() -> None:
    """验证最新锚点位于零点时 today 窗口仍保留该行数据。"""
    zone = ZoneInfo("Asia/Shanghai")
    midnight = datetime(2026, 3, 10, 0, 0, tzinfo=zone)
    since, until = resolve_window(
        "2026-03",
        "month",
        zone,
        WindowOptions(window="today", latest=midnight),
    )
    assert since == midnight.astimezone(UTC)
    assert until > since


def test_build_docx_sanitizes_xml_illegal_control_characters() -> None:
    """验证 Word 导出清理各处 XML 非法控制字符。"""
    chart_node = NodeValue(
        kind="bar",
        title="能\x0b耗",
        x_axis="category",
        categories=["车间\x0bA", "车间\x0cB"],
        series=[ChartSeries(name="电\x01耗", values=["10", "20"], points=[])],
    )
    table_node = NodeValue(
        kind="dsTable",
        columns=["指标\x08"],
        rows=[["正常\x0b值"]],
    )
    template = TemplateBody(
        name="t",
        granularity="day",
        page_json=PageSettings(
            header="页眉\x01标题",
            footer="页脚\x02内容",
            watermark=Watermark(text="内部\x0c机密"),
        ),
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="paragraph",
                    content=[DocumentNode(type="text", text="line1\x0bline2")],
                ),
                DocumentNode(
                    type="codeBlock",
                    content=[DocumentNode(type="text", text="a\x00=1")],
                ),
                DocumentNode(type="dsChart"),
                DocumentNode(type="dsTable"),
            ],
        ),
    )
    preview = PreviewOut(
        is_valid=True,
        period="2026-03-01",
        timezone="UTC",
        metrics=[],
        nodes={"content.2": chart_node, "content.3": table_node},
        warnings=["提示\x07信息"],
    )

    result = build_docx(template, preview)
    document = Document(io.BytesIO(result.payload))
    texts = [paragraph.text for paragraph in document.paragraphs]
    assert "line1line2" in texts
    assert "a=1" in texts
    assert "页眉标题" in document.sections[0].header.paragraphs[0].text
    assert document.tables[0].cell(1, 0).text == "正常值"


class _StyleAdder(Protocol):
    """收敛 python-docx 动态样式注册方法。"""

    def add_style(self, name: str, style_type: WD_STYLE_TYPE) -> object:
        """按名称和类型注册段落样式。

        Args: name, style_type。
        """
        ...


def test_draw_chart_falls_back_to_raster_on_xml_syntax_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证原生图表生成遇语法错误时回退到光栅渲染并记录警告。

    Args: monkeypatch。
    """

    def raise_xml_error(*_args: object, **_kwargs: object) -> None:
        """模拟原生图表 XML 语法错误。

        Args: _args, _kwargs。
        """
        raise SyntaxError("bad xml")

    fallback_called: list[str] = []

    def fake_render_chart(*_args: object, **_kwargs: object) -> bytes:
        """记录光栅回退调用并模拟渲染失败。

        Args: _args, _kwargs。
        """
        fallback_called.append("raster")
        raise RuntimeError("font unavailable")

    monkeypatch.setattr(docx_builder, "add_chart", raise_xml_error)
    monkeypatch.setattr(docx_builder, "render_chart", fake_render_chart)
    template = TemplateBody(
        name="t",
        granularity="day",
        doc_json=DocumentNode(
            type="doc", content=[DocumentNode(type="dsChart")]
        ),
    )
    preview = PreviewOut(
        is_valid=True,
        period="2026-03-01",
        timezone="UTC",
        metrics=[],
        nodes={
            "content.0": NodeValue(
                kind="bar",
                categories=["A"],
                series=[ChartSeries(name="值", values=["1"], points=[])],
            )
        },
        warnings=[],
    )

    result = build_docx(template, preview)
    assert fallback_called == ["raster"]
    assert any("原生图表失败" in warning for warning in result.warnings)


def test_docx_import_parses_heading_numbers_and_fits_margin_sum() -> None:
    """验证 Word 导入正确约束标题级别并将页边距调整至合法范围。"""
    document = Document()
    document.sections[0].page_width = Cm(10)
    document.sections[0].page_height = Cm(12)
    document.sections[0].left_margin = Cm(6)
    document.sections[0].right_margin = Cm(6)
    document.sections[0].top_margin = Cm(7)
    document.sections[0].bottom_margin = Cm(7)
    styles = cast(_StyleAdder, document.styles)
    for style_name in (
        "Heading 0",
        "Heading 10",
        "Heading 12",
        "Heading Foo 3",
    ):
        styles.add_style(style_name, WD_STYLE_TYPE.PARAGRAPH)
    document.add_paragraph("Zero", style="Heading 0")
    document.add_paragraph("Ten", style="Heading 10")
    document.add_paragraph("Twelve", style="Heading 12")
    document.add_paragraph("Other", style="Heading Foo 3")
    raw = io.BytesIO()
    document.save(raw)

    imported = import_docx(raw.getvalue())
    nodes = imported.doc_json.content
    assert [node.type for node in nodes] == [
        "paragraph",
        "heading",
        "heading",
        "paragraph",
    ]
    assert nodes[1].attrs["level"] == 6
    assert nodes[2].attrs["level"] == 6

    checked = validate_template(
        TemplateBody(
            name="imported",
            granularity="day",
            doc_json=imported.doc_json,
            page_json=imported.page_json,
        )
    )
    assert checked.is_valid
