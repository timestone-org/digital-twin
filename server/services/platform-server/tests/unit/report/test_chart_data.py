"""图表三种横轴的折算口径，以及 Word 原生图表对这份产物的逐字使用。"""

import io
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from docx import Document
from matplotlib import font_manager
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.services import ColumnSpec, EffectiveRow
from platform_server.apps.report.schemas.api_source import (
    ReportApiColumn,
    ReportApiSource,
)
from platform_server.apps.report.schemas.document import DocumentNode
from platform_server.apps.report.schemas.nodes import DataNodeSpec
from platform_server.apps.report.schemas.preview import (
    ChartSeries,
    NodeValue,
    PreviewOut,
)
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.chart_ooxml import chart_xml
from platform_server.apps.report.services.chart_raster import render_chart
from platform_server.apps.report.services.document import validate_template
from platform_server.apps.report.services.docx_builder import build_docx
from platform_server.apps.report.services.metrics import PreviewContext
from platform_server.apps.report.services.preview import preview
from platform_server.apps.report.services.source import SourceData
from platform_server.apps.report.services.table import build_table


def chart_body(api_sources=(), **attrs):
    """构造仅含单个图表节点的测试模板。

    Args: api_sources, attrs。
    """
    return TemplateBody(
        name="图表",
        api_sources=list(api_sources),
        doc_json=DocumentNode(
            type="doc",
            content=[DocumentNode(type="dsChart", attrs=attrs)],
        ),
    )


def workshop_rows():
    """构造多车间示例能耗数据。"""
    stamp = datetime(2026, 9, 1, tzinfo=UTC)
    rows = [("一车间", "10", "1"), ("二车间", "20", "2"), ("一车间", "30", "3")]
    return SourceData(
        rows=tuple(
            EffectiveRow(
                ts=stamp + timedelta(minutes=index),
                source="api",
                values={"shop": shop, "power": power, "water": water},
            )
            for index, (shop, power, water) in enumerate(rows)
        ),
        columns=(
            ColumnSpec("shop", "车间", "text", None),
            ColumnSpec("power", "用电", "number", "kWh"),
            ColumnSpec("water", "用水", "number", "t"),
        ),
        is_truncated=False,
    )


def energy_source():
    """构造能耗测试 API 数据来源定义。"""
    return ReportApiSource(
        code="energy",
        name="能耗",
        connection="ems",
        path="/energy",
        columns=[
            ReportApiColumn(
                key="shop", name="车间", pointer="/s", data_type="text"
            ),
            ReportApiColumn(key="power", name="用电", pointer="/p"),
            ReportApiColumn(key="water", name="用水", pointer="/w"),
        ],
    )


async def run_chart(monkeypatch, body, data, timezone="UTC"):
    """使用指定数据执行图表预览并返回结果。

    Args: monkeypatch, body, data, timezone。
    """
    monkeypatch.setattr(PreviewContext, "read", AsyncMock(return_value=data))
    async with AsyncSession() as session:
        return await preview(session, PreviewContext(body, "2026-09", timezone))


SERIES = [  # 测试图表的示例系列配置
    {"table": "api:energy", "key": "power", "name": "用电"},
    {"table": "api:energy", "key": "water", "name": "用水"},
]


async def test_category_axis_groups_rows_in_first_seen_order(monkeypatch):
    """验证分类轴按首次出现顺序分组并聚合数值。

    Args: monkeypatch。
    """
    body = chart_body(
        [energy_source()],
        kind="bar",
        x_axis="category",
        category_key="shop",
        agg="sum",
        series=SERIES,
    )
    result = await run_chart(monkeypatch, body, workshop_rows())
    node = result.nodes["content.0"]
    assert result.is_valid, result.warnings
    assert node.x_axis == "category"
    assert node.categories == ["一车间", "二车间"]
    assert [series.values for series in node.series] == [
        ["40", "20"],
        ["4", "2"],
    ]
    assert node.series[0].points == []


async def test_field_axis_turns_each_series_into_one_category(monkeypatch):
    """验证字段轴将各系列转换为单独分类项。

    Args: monkeypatch。
    """
    body = chart_body(
        [energy_source()],
        kind="pie",
        title="能耗构成",
        x_axis="field",
        agg="last",
        series=SERIES,
    )
    result = await run_chart(monkeypatch, body, workshop_rows())
    node = result.nodes["content.0"]
    assert node.categories == ["用电", "用水"]
    assert [series.name for series in node.series] == ["能耗构成"]
    assert node.series[0].values == ["30", "3"]


async def test_category_limit_marks_truncation(monkeypatch):
    """验证分类数量受限时会截断并标记截断状态。

    Args: monkeypatch。
    """
    body = chart_body(
        [energy_source()],
        x_axis="category",
        category_key="shop",
        limit=1,
        series=SERIES[:1],
    )
    result = await run_chart(monkeypatch, body, workshop_rows())
    assert result.nodes["content.0"].categories == ["一车间"]
    assert result.nodes["content.0"].is_truncated


async def test_time_labels_follow_bucket_in_business_timezone(monkeypatch):
    """验证时间轴标签按业务时区和分桶粒度生成。

    Args: monkeypatch。
    """
    start = datetime(2026, 8, 31, 16, tzinfo=UTC)
    data = SourceData(
        rows=tuple(
            EffectiveRow(
                ts=start + timedelta(days=day), source="t", values={"v": "1"}
            )
            for day in range(3)
        ),
        columns=(ColumnSpec("v", "值", "number", None),),
        is_truncated=False,
    )
    body = chart_body(bucket="day", series=[{"table": "energy", "key": "v"}])
    result = await run_chart(monkeypatch, body, data, "Asia/Shanghai")
    node = result.nodes["content.0"]
    assert node.categories == ["09-01", "09-02", "09-03"]
    assert len(node.series[0].points) == 3
    assert node.series[0].name == "值"


async def test_time_axis_aligns_series_on_union_of_moments(monkeypatch):
    """验证多系列时间轴按时刻并集对齐并保留缺失位。

    Args: monkeypatch。
    """
    stamp = datetime(2026, 9, 1, tzinfo=UTC)
    first = SourceData(
        rows=(EffectiveRow(ts=stamp, source="t", values={"v": "1"}),),
        columns=(ColumnSpec("v", "本期", "number", None),),
        is_truncated=False,
    )
    second = SourceData(
        rows=(
            EffectiveRow(
                ts=stamp + timedelta(hours=1), source="t", values={"v": "2"}
            ),
        ),
        columns=(ColumnSpec("v", "上期", "number", None),),
        is_truncated=False,
    )
    monkeypatch.setattr(
        PreviewContext, "read", AsyncMock(side_effect=[first, second])
    )
    body = chart_body(
        time_format="time",
        series=[
            {"table": "energy", "key": "v"},
            {"table": "energy", "key": "v", "offset": -1},
        ],
    )
    async with AsyncSession() as session:
        result = await preview(session, PreviewContext(body, "2026-09", "UTC"))
    node = result.nodes["content.0"]
    assert node.categories == ["00:00", "01:00"]
    assert [series.values for series in node.series] == [
        ["1", None],
        [None, "2"],
    ]


@pytest.mark.parametrize(
    ("attrs", "message"),
    [
        ({"kind": "pie"}, "饼图"),
        ({"x_axis": "category"}, "分类字段"),
        ({"x_axis": "category", "category_key": "missing"}, "映射列"),
    ],
)
def test_axis_combinations_are_validated_before_saving(attrs, message):
    """验证不合法的图表横轴与系列组合在保存前被拦截。

    Args: attrs, message。
    """
    body = chart_body([energy_source()], series=SERIES[:1], **attrs)
    result = validate_template(body)
    assert not result.is_valid
    assert message in result.issues[0].message


def test_category_axis_rejects_series_from_mixed_sources():
    """验证分类轴拒绝混用不同数据来源的系列。"""
    body = chart_body(
        [energy_source()],
        x_axis="category",
        category_key="shop",
        series=[SERIES[0], {"table": "energy", "key": "v"}],
    )
    assert "同一个数据来源" in validate_template(body).issues[0].message


def pie_node():
    """构造含空值切片的测试饼图节点。"""
    return NodeValue(
        kind="pie",
        title="构成",
        x_axis="field",
        categories=["用电", "用水", "用气"],
        series=[ChartSeries(name="构成", points=[], values=["3", None, "1"])],
    )


def test_native_pie_has_one_colored_slice_per_category_and_legend():
    """验证原生饼图为各分类生成着色切片、百分比与图例。"""
    xml = chart_xml(pie_node()).decode()
    assert xml.count("<c:dPt>") == 3
    assert '<c:showPercent val="1"/>' in xml
    assert "<c:legend>" in xml
    assert '<c:pt idx="1">' not in xml.split("<c:val>")[1]


def test_single_series_line_has_no_legend_and_uses_server_labels():
    """验证单系列折线图省略图例并使用服务端分类标签。"""
    node = NodeValue(
        kind="line",
        categories=["2026-01", "2026-02"],
        series=[ChartSeries(name="值", points=[], values=["1", "2"])],
    )
    xml = chart_xml(node).decode()
    assert "<c:legend>" not in xml
    assert "<c:v>2026-02</c:v>" in xml
    assert "<c:majorGridlines>" in xml


@pytest.mark.usefixtures("report_cjk_font")
def test_chart_without_categories_is_rejected():
    """验证缺少分类数据的图表在导出时被拒绝。"""
    with pytest.raises(ValueError, match="有效数据"):
        chart_xml(NodeValue(kind="bar"))
    with pytest.raises(ValueError, match="有效数据"):
        render_chart(NodeValue(kind="bar"))


def test_raster_pie_is_png_with_preferred_chinese_font(
    report_font_catalog: font_manager.FontManager, report_cjk_font: Path
) -> None:
    """验证光栅饼图输出 PNG 并按优先级选择中文字体。

    Args: report_font_catalog, report_cjk_font。
    """
    glyphs = font_manager.get_font(report_cjk_font).get_charmap()
    assert all(ord(char) in glyphs for char in "用电用水用气")
    with patch.object(
        report_font_catalog,
        "findfont",
        wraps=report_font_catalog.findfont,
    ) as lookup:
        assert render_chart(pie_node()).startswith(b"\x89PNG\r\n\x1a\n")
    lookup.assert_called_once()
    assert lookup.call_args.args[0].get_family() == [
        "Noto Sans CJK SC",
        "Noto Sans CJK JP",
        "Arial Unicode MS",
        "SimHei",
    ]
    assert lookup.call_args.kwargs == {"fallback_to_default": False}


def test_raster_without_chinese_font_disallows_default_fallback(
    report_font_catalog: font_manager.FontManager,
) -> None:
    """验证缺失中文字体时禁止回退到默认字体。

    Args: report_font_catalog。
    """
    assert report_font_catalog.get_font_names() == ["DejaVu Sans"]
    with pytest.raises(
        ValueError, match="fallback to the default font was disabled"
    ):
        render_chart(pie_node())


def test_word_embeds_native_pie_with_caption():
    """验证导出 Word 文档嵌入原生饼图并带题注段落。"""
    body = chart_body(kind="pie", x_axis="field")
    result = build_docx(
        body,
        PreviewOut(
            is_valid=True,
            period="2026-09",
            timezone="UTC",
            metrics=[],
            nodes={"content.0": pie_node()},
            warnings=[],
        ),
    )
    document = Document(io.BytesIO(result.payload))
    assert document.paragraphs[0].text == "构成"
    assert document.paragraphs[0].style.name == "Caption"
    with zipfile.ZipFile(io.BytesIO(result.payload)) as archive:
        assert b"<c:pieChart>" in archive.read("word/charts/chart1.xml")
    assert not result.warnings


def test_native_line_is_straight_and_axis_has_no_trailing_dot():
    """验证原生折线图使用折线连接且坐标轴格式无多余小数点。"""
    xml = chart_xml(
        NodeValue(
            kind="line",
            categories=["a", "b"],
            series=[ChartSeries(name="值", points=[], values=["1", "2"])],
        )
    ).decode()
    assert '<c:smooth val="0"/></c:ser>' in xml
    assert 'formatCode="0.##"' not in xml


def test_pie_percent_labels_sit_outside_slices():
    """验证饼图百分比标签位于扇区外侧。"""
    assert '<c:dLblPos val="outEnd"/>' in chart_xml(pie_node()).decode()


@pytest.mark.parametrize(
    ("bucket", "label"),
    [("day", "2026-09-01"), ("hour", "2026-09-01 08:00"), ("month", "2026-09")],
)
def test_table_auto_time_label_follows_bucket(bucket, label):
    """验证表格自动时间列标签随分桶粒度与业务时区变化。

    Args: bucket, label。
    """
    data = SourceData(
        rows=(
            EffectiveRow(
                ts=datetime(2026, 9, 1, tzinfo=UTC),
                source="t",
                values={"v": "1"},
            ),
        ),
        columns=(ColumnSpec("v", "值", "number", None),),
        is_truncated=False,
    )
    table = build_table(
        data,
        DataNodeSpec(table="t", keys=["v"], bucket=bucket),
        "Asia/Shanghai",
    )
    assert table.rows[0][0] == label
