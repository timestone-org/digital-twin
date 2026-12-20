"""API 映射结果在试算、指标与出稿之间共用同一快照。"""

import io
import uuid
import zipfile
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from docx.oxml import parse_xml
from sqlalchemy.ext.asyncio import AsyncSession
from unit.report.api_source_fakes import read, source

from platform_server.apps.dataset.services import ColumnSpec, EffectiveRow
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.api_source import ReportApiSource
from platform_server.apps.report.schemas.document import DocumentNode, MetricDef
from platform_server.apps.report.schemas.preview import PreviewIn
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services import metrics, template_preview
from platform_server.apps.report.services.document import validate_template
from platform_server.apps.report.services.docx_builder import build_docx
from platform_server.apps.report.services.metrics import PreviewContext
from platform_server.apps.report.services.preview import preview
from platform_server.apps.report.services.source import SourceData


def api_template(**changes):
    """构造包含 API 数据源的报告模板。Args: changes。"""
    source = ReportApiSource(
        code="energy",
        name="能源接口",
        connection="ems",
        path="/monthly",
        offset=-1,
        columns=[
            {"key": "value", "name": "用量", "pointer": "/amount"},
        ],
    )
    return TemplateBody(name="API 报告", api_sources=[source], **changes)


def api_snapshot(count=3):
    """构造指定行数的 API 数据快照。Args: count。"""
    start = datetime(2026, 8, 1, tzinfo=UTC)
    return {
        "api:energy": SourceData(
            rows=tuple(
                EffectiveRow(
                    ts=start + timedelta(days=index),
                    source="api:energy",
                    values={"value": Decimal("0.1")},
                )
                for index in range(count)
            ),
            columns=(ColumnSpec("value", "用量", "number", ""),),
            is_truncated=False,
        )
    }


async def test_metrics_tables_and_charts_reuse_api_snapshot(monkeypatch):
    """验证指标、表格与图表复用同一份 API 快照。Args: monkeypatch。"""
    ledger = AsyncMock(side_effect=AssertionError("不应读取台账"))
    monkeypatch.setattr(metrics, "read_window", ledger)
    body = api_template(
        metrics=[
            MetricDef(name="总量", table="api:energy", key="value", agg="sum")
        ],
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="dsTable",
                    attrs={"table": "api:energy", "keys": ["value"]},
                ),
                DocumentNode(
                    type="dsChart",
                    attrs={"series": [{"table": "api:energy", "key": "value"}]},
                ),
            ],
        ),
    )
    context = PreviewContext(body, "2026-09", "UTC", api_data=api_snapshot())
    async with AsyncSession() as session:
        result = await preview(session, context)
    assert result.is_valid
    assert result.metrics[0].value == "0.3"
    assert result.metrics[0].since == datetime(2026, 8, 1, tzinfo=UTC)
    assert result.metrics[0].until == datetime(2026, 9, 1, tzinfo=UTC)
    assert len(result.nodes["content.0"].rows) == 3
    assert len(result.nodes["content.1"].series[0].points) == 3
    assert len(context.windows) == 1
    ledger.assert_not_called()


@pytest.mark.parametrize(
    "changes", [{"offset": 1}, {"window": "1mo"}, {"anchor": "latest"}]
)
def test_api_metric_rejects_a_second_time_window(changes):
    """验证 API 指标拒绝重复配置时间窗口。Args: changes。"""
    body = api_template(
        metrics=[
            MetricDef(name="值", table="api:energy", key="value", **changes)
        ]
    )
    result = validate_template(body)
    assert not result.is_valid
    assert result.issues[0].where == "metrics.0"
    assert "数据来源" in result.issues[0].message


@pytest.mark.parametrize(
    ("table", "key"), [("api:unknown", "value"), ("api:energy", "missing")]
)
def test_api_metric_rejects_undefined_source_or_field(table, key):
    """验证 API 指标拒绝未定义的来源或字段。Args: table, key。"""
    body = api_template(metrics=[MetricDef(name="值", table=table, key=key)])
    assert not validate_template(body).is_valid


async def test_api_samples_are_available_before_inserting_content():
    """验证未插入正文节点时试算仍返回 API 样本结果。"""
    context = PreviewContext(
        api_template(), "2026-09", "UTC", api_data=api_snapshot(7)
    )
    async with AsyncSession() as session:
        result = await preview(session, context)
    assert result.is_valid
    assert result.checked_at is not None
    sample = result.api_results[0]
    assert sample.source_code == "energy"
    assert sample.name == "能源接口"
    assert sample.row_count == 7
    assert sample.columns == ["用量"]
    assert sample.rows == [["0.1"]] * 5


async def test_api_source_is_not_silently_replaced_when_not_fetched():
    """验证未获取 API 数据时指标显式报错而不静默替换。"""
    body = api_template(
        metrics=[MetricDef(name="值", table="api:energy", key="value")]
    )
    async with AsyncSession() as session:
        result = await preview(session, PreviewContext(body, "2026-09", "UTC"))
    assert not result.is_valid
    assert result.metrics[0].value is None
    assert "尚未获取" in result.metrics[0].error


async def test_trial_fetches_api_after_ending_database_transaction(monkeypatch):
    """验证试算在结束数据库事务后发起 API 读取。Args: monkeypatch。"""
    body = api_template()
    monkeypatch.setattr(
        template_preview,
        "require_template",
        AsyncMock(return_value=SimpleNamespace(body_json=body.model_dump())),
    )
    async with AsyncSession() as session:
        await session.begin()
        assert session.in_transaction()

        async def fetch(*_arguments):
            """断言事务已结束并返回 API 快照。Args: _arguments。"""
            assert not session.in_transaction()
            return api_snapshot()

        reader = AsyncMock(side_effect=fetch)
        monkeypatch.setattr(template_preview, "fetch_api_sources", reader)
        result = await template_preview.preview_template(
            session, uuid.uuid4(), PreviewIn(period="2026-09"), "UTC"
        )
    assert result.api_results[0].row_count == 3
    reader.assert_awaited_once()


async def test_trial_degrades_per_api_source(monkeypatch):
    """验证单个 API 来源失败时仅影响对应来源与指标。Args: monkeypatch。"""
    broken = ReportApiSource(
        code="broken",
        name="能管月度能耗",
        connection="ems",
        path="/broken",
        columns=[{"key": "value", "name": "用量", "pointer": "/amount"}],
    )
    body = api_template(
        metrics=[
            MetricDef(name="总量", table="api:energy", key="value", agg="sum"),
            MetricDef(name="断开", table="api:broken", key="value", agg="sum"),
        ]
    )
    body.api_sources.append(broken)
    monkeypatch.setattr(
        template_preview,
        "require_template",
        AsyncMock(return_value=SimpleNamespace(body_json=body.model_dump())),
    )

    async def fetch(sources, *_arguments):
        """模拟指定来源失败。Args: sources, _arguments。"""
        if sources[0].code == "broken":
            raise ReportInvalid("数据来源「能管月度能耗」：API 取数超时")
        return api_snapshot()

    monkeypatch.setattr(
        template_preview, "fetch_api_sources", AsyncMock(side_effect=fetch)
    )
    async with AsyncSession() as session:
        result = await template_preview.preview_template(
            session, uuid.uuid4(), PreviewIn(period="2026-09"), "UTC"
        )
    by_name = {metric.name: metric for metric in result.metrics}
    assert by_name["总量"].error is None
    assert "API 取数超时" in (by_name["断开"].error or "")
    results = {item.source_code: item for item in result.api_results}
    assert results["energy"].error is None
    assert "API 取数超时" in (results["broken"].error or "")
    assert not result.is_valid


def precise_inline_context(value):
    """构造带行内指标引用的试算上下文。Args: value。"""
    body = api_template(
        metrics=[
            MetricDef(
                name="总量", table="api:energy", key="value", mode="latest"
            )
        ],
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="paragraph",
                    content=[
                        DocumentNode(type="text", text="合计："),
                        DocumentNode(
                            type="metricRef",
                            attrs={
                                "expr": "{总量}",
                                "precision": 3,
                                "unit": " kWh",
                            },
                        ),
                    ],
                )
            ],
        ),
    )
    data = api_snapshot(1)
    data["api:energy"].rows[0].values["value"] = Decimal(value)
    return PreviewContext(body, "2026-09", "UTC", api_data=data)


@pytest.mark.parametrize(
    "value", ["9007199254740993.125", "-9007199254740993.125", "0.125"]
)
async def test_direct_metric_reference_preserves_decimal_precision(value):
    """验证直接引用指标时保留十进制小数精度。Args: value。"""
    context = precise_inline_context(value)
    async with AsyncSession() as session:
        result = await preview(session, context)
    assert result.metrics[0].value == value
    assert result.nodes["content.0.content.1"].text == f"{value} kWh"


async def test_a_metric_ref_without_its_own_unit_uses_the_metric_unit():
    """验证行内引用未指定单位时采用指标定义单位。"""
    context = precise_inline_context("25.5")
    context.template.metrics[0].unit = "℃"
    node = context.template.doc_json.content[0].content[1]
    node.attrs["unit"] = ""
    async with AsyncSession() as session:
        result = await preview(session, context)
    assert result.nodes["content.0.content.1"].text == "25.500℃"


async def test_a_metric_ref_unit_of_its_own_wins_over_the_metric_unit():
    """验证行内引用自带单位优先于指标定义单位。"""
    context = precise_inline_context("25.5")
    context.template.metrics[0].unit = "℃"
    async with AsyncSession() as session:
        result = await preview(session, context)
    assert result.nodes["content.0.content.1"].text == "25.500 kWh"


async def test_a_node_warning_names_the_node_instead_of_its_path():
    """验证节点告警使用可读节点名称而非内部路径。"""
    context = precise_inline_context("25.5")
    context.api_errors["api:energy"] = "数据来源「能源接口」：API 取数超时"
    async with AsyncSession() as session:
        result = await preview(session, context)
    node_warnings = [item for item in result.warnings if "节点" in item]
    assert node_warnings == ["第 1 段的数字 {总量}：节点引用的指标不可用"]
    assert not any("content." in item for item in result.warnings)


async def test_two_nodes_with_the_same_label_warn_once():
    """验证相同文案的多个节点告警去重为一条。"""
    context = precise_inline_context("25.5")
    paragraph = context.template.doc_json.content[0]
    paragraph.content.append(paragraph.content[1].model_copy(deep=True))
    context.api_errors["api:energy"] = "数据来源「能源接口」：API 取数超时"
    async with AsyncSession() as session:
        result = await preview(session, context)
    assert len(result.nodes) == 2
    assert len(result.warnings) == len(set(result.warnings))


async def test_word_inline_paragraph_uses_exact_metric_value():
    """验证导出的 Word 行内段落保留精确指标数值。"""
    context = precise_inline_context("9007199254740993.125")
    async with AsyncSession() as session:
        result = await preview(session, context)
    generated = build_docx(context.template, result)
    with zipfile.ZipFile(io.BytesIO(generated.payload)) as archive:
        xml = parse_xml(archive.read("word/document.xml"))
    namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    paragraph = xml.find(f"{{{namespace}}}body/{{{namespace}}}p")
    assert paragraph is not None
    text = "".join(
        item.text or "" for item in paragraph.iter(f"{{{namespace}}}t")
    )
    assert text == "合计：9007199254740993.125 kWh"


def typed_inline_context(kind, value):
    """构造指定字段类型的行内与表格试算上下文。Args: kind, value。"""
    body = api_template(
        metrics=[
            MetricDef(
                name="字段", table="api:energy", key="value", mode="latest"
            )
        ],
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="paragraph",
                    content=[
                        DocumentNode(type="text", text="字段："),
                        DocumentNode(
                            type="metricRef",
                            attrs={
                                "expr": "{字段}",
                                "precision": 2,
                                "unit": " kWh",
                            },
                        ),
                    ],
                ),
                DocumentNode(
                    type="dsTable",
                    attrs={"table": "api:energy", "keys": ["value"]},
                ),
            ],
        ),
    )
    body.api_sources[0].columns[0].data_type = kind
    found = SourceData(
        rows=(
            EffectiveRow(
                ts=datetime(2026, 8, 1, tzinfo=UTC),
                source="api:energy",
                values={"value": value},
            ),
        ),
        columns=(ColumnSpec("value", "字段", kind, ""),),
        is_truncated=False,
    )
    return PreviewContext(
        body, "2026-09", "UTC", api_data={"api:energy": found}
    )


@pytest.mark.parametrize(
    ("kind", "value", "expected"),
    [
        ("text", "00123", "00123"),
        ("boolean", True, "true"),
        ("boolean", False, "false"),
    ],
)
async def test_direct_text_and_boolean_keep_their_type(kind, value, expected):
    """验证文本与布尔字段保持类型。Args: kind, value, expected。"""
    context = typed_inline_context(kind, value)
    async with AsyncSession() as session:
        result = await preview(session, context)
    assert result.nodes["content.0.content.1"].text == expected
    assert result.nodes["content.1"].rows[0][1] == expected


@pytest.mark.parametrize(
    ("kind", "value", "expected"),
    [("text", "00123", "字段：00123"), ("boolean", True, "字段：true")],
)
async def test_word_paragraph_preserves_text_codes_and_boolean(
    kind, value, expected
):
    """验证段落保留文本与布尔值。Args: kind, value, expected。"""
    context = typed_inline_context(kind, value)
    async with AsyncSession() as session:
        result = await preview(session, context)
    generated = build_docx(context.template, result)
    with zipfile.ZipFile(io.BytesIO(generated.payload)) as archive:
        xml = parse_xml(archive.read("word/document.xml"))
    namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    paragraph = xml.find(f"{{{namespace}}}body/{{{namespace}}}p")
    assert paragraph is not None
    text = "".join(
        item.text or "" for item in paragraph.iter(f"{{{namespace}}}t")
    )
    assert text == expected


@pytest.mark.parametrize("kind", ["text", "boolean"])
def test_chart_rejects_non_numeric_api_fields(kind):
    """验证图表校验拒绝非数值型 API 字段。Args: kind。"""
    context = typed_inline_context(kind, "00123" if kind == "text" else True)
    context.template.doc_json = DocumentNode(
        type="doc",
        content=[
            DocumentNode(
                type="dsChart",
                attrs={"series": [{"table": "api:energy", "key": "value"}]},
            )
        ],
    )
    checked = validate_template(context.template)
    assert not checked.is_valid
    assert "数字类型" in checked.issues[0].message


@pytest.mark.parametrize(
    ("expression", "expected"),
    [("IF(1 == 1, '00123', '0')", "00123"), ("1 < 2", "true")],
)
async def test_formula_result_type_controls_inline_presentation(
    expression, expected
):
    """验证公式结果类型决定行内展示文本。Args: expression, expected。"""
    body = TemplateBody(
        name="公式",
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="paragraph",
                    content=[
                        DocumentNode(
                            type="metricRef",
                            attrs={"expr": expression, "unit": " kWh"},
                        )
                    ],
                ),
            ],
        ),
    )
    async with AsyncSession() as session:
        result = await preview(session, PreviewContext(body, "2026-09", "UTC"))
    assert result.nodes["content.0.content.0"].text == expected


def list_template(wanted, count):
    """构造逐项引用单行扁平列表字段的报告模板。Args: wanted, count。"""
    return TemplateBody(
        name="能管月报",
        api_sources=[wanted],
        metrics=[
            MetricDef(
                name=f"取值{index}",
                table="api:usage",
                key=f"item_{index}",
                mode="latest",
            )
            for index in range(count)
        ],
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="paragraph",
                    content=[
                        DocumentNode(
                            type="metricRef",
                            attrs={
                                "expr": f"{{取值{index}}}",
                                "precision": None,
                            },
                        )
                        for index in range(count)
                    ],
                )
            ],
        ),
    )


async def test_flat_list_items_reach_the_word_document_one_by_one():
    """验证扁平列表各项值逐一写入导出 Word 文档。"""
    values = ["1.2", "2.3", "2026年11月", "增长", "5.6", "6.7", "7.8"]
    columns = [
        {
            "key": f"item_{index}",
            "name": f"取值{index}",
            "pointer": f"/{index}",
            "data_type": "text" if index in (2, 3) else "number",
        }
        for index in range(len(values))
    ]
    wanted = source(rows_pointer="", row_shape="single", columns=columns)
    data = await read(values, wanted=wanted)
    body = list_template(wanted, len(values))
    context = PreviewContext(body, "2026-10", "UTC", api_data=data)
    async with AsyncSession() as session:
        result = await preview(session, context)

    assert [metric.value for metric in result.metrics] == values
    assert [metric.error for metric in result.metrics] == [None] * len(values)
    generated = build_docx(context.template, result)
    with zipfile.ZipFile(io.BytesIO(generated.payload)) as archive:
        xml = parse_xml(archive.read("word/document.xml"))
    namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    text = "".join(item.text or "" for item in xml.iter(f"{{{namespace}}}t"))
    assert text == "".join(values)
