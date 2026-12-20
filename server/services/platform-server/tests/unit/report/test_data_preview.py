"""报告数据节点的配置校验与真实展示口径。"""

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.services import ColumnSpec, EffectiveRow
from platform_server.apps.report.schemas.document import DocumentNode
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.aggregation import format_value
from platform_server.apps.report.services.document import validate_template
from platform_server.apps.report.services.metrics import PreviewContext
from platform_server.apps.report.services.preview import preview
from platform_server.apps.report.services.source import SourceData
from platform_server.apps.report.services.worker import _require_complete


def chart_template(**attrs):
    """构造含单个图表节点的趋势报告模板。

    Args: attrs。
    """
    return TemplateBody(
        name="趋势报告",
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="dsChart",
                    attrs={
                        "series": [{"table": "energy", "key": "value"}],
                        **attrs,
                    },
                )
            ],
        ),
    )


def sample_rows():
    """构造跨两日的示例时序数据行。"""
    start = datetime(2026, 9, 1, tzinfo=UTC)
    return SourceData(
        rows=tuple(
            EffectiveRow(
                ts=start + timedelta(hours=hour),
                source="test",
                values={"value": str(hour + 1)},
            )
            for hour in (0, 1, 24)
        ),
        columns=(ColumnSpec("value", "用量", "number", "kWh"),),
        is_truncated=False,
    )


@pytest.mark.parametrize("node_type", ["dsChart", "dsTable"])
def test_data_node_limits_are_checked_before_saving(node_type):
    """验证数据节点行数上限在模板保存前被校验拦截。

    Args: node_type。
    """
    body = chart_template(limit=2000)
    body.doc_json.content[0].type = node_type
    result = validate_template(body)
    assert not result.is_valid
    assert result.issues[0].where.startswith("content.0")
    assert "2000" not in result.issues[0].message
    assert "https://" not in result.issues[0].message


@pytest.mark.parametrize("node_type", ["dsChart", "dsTable"])
def test_missing_data_node_source_blocks_template_validation(node_type):
    """验证缺少数据来源的数据节点会阻止模板通过校验。

    Args: node_type。
    """
    body = chart_template()
    body.doc_json.content[0] = DocumentNode(type=node_type)
    assert not validate_template(body).is_valid


async def test_chart_limit_keeps_latest_points_and_reports_truncation(
    monkeypatch,
):
    """验证图表限制点数时保留最新数据并标记截断。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        PreviewContext, "read", AsyncMock(return_value=sample_rows())
    )
    async with AsyncSession() as session:
        result = await preview(
            session,
            PreviewContext(chart_template(limit=1), "2026-09", "UTC"),
        )
    chart = result.nodes["content.0"]
    assert [point.value for point in chart.series[0].points] == ["25"]
    assert chart.is_truncated


async def test_chart_buckets_aggregate_before_sorting(monkeypatch):
    """验证图表先按分桶聚合再按指定顺序排列数据点。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        PreviewContext, "read", AsyncMock(return_value=sample_rows())
    )
    body = chart_template(bucket="day", agg="sum", order="desc")
    async with AsyncSession() as session:
        result = await preview(session, PreviewContext(body, "2026-09", "UTC"))
    points = result.nodes["content.0"].series[0].points
    assert [point.value for point in points] == ["25", "3"]
    assert points[0].ts > points[1].ts


@pytest.mark.parametrize("node_type", ["metricRef", "condText"])
async def test_an_unconfigured_text_node_renders_a_placeholder_not_a_failure(
    node_type,
):
    """验证未配置表达式的文本节点渲染占位符而非判定失败。

    Args: node_type。
    """
    body = TemplateBody(
        name="周报",
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="paragraph",
                    content=[DocumentNode(type=node_type, attrs={"expr": ""})],
                )
            ],
        ),
    )
    async with AsyncSession() as session:
        result = await preview(session, PreviewContext(body, "2026-09", "UTC"))
    assert [node.text for node in result.nodes.values()] == ["[数据未配置]"]
    assert result.is_valid
    _require_complete(result)


@pytest.mark.parametrize(
    ("value", "kind", "expected"),
    [
        (True, "bool", "true"),
        (False, "bool", "false"),
        (None, "bool", "—"),
        ("True", "string", "True"),
        ("旧数据", "bool", "旧数据"),
        (True, "boolean", "true"),
    ],
)
def test_ledger_boolean_text_preserves_other_kinds(
    value: object, kind: str, expected: str
) -> None:
    """验证布尔值文本格式化不影响其他字段类型。

    Args: value, kind, expected。
    """
    assert format_value(value, kind) == expected
