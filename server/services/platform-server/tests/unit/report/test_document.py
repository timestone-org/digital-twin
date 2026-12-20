"""模板引用、循环依赖、资源上限和精确聚合。"""

from decimal import Decimal

import pytest
from pydantic import ValidationError

from platform_server.apps.report.schemas.document import DocumentNode, MetricDef
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.aggregation import (
    aggregate,
    format_number,
    wire_value,
)
from platform_server.apps.report.services.document import (
    validate_template,
    walk_nodes,
)


def test_decimal_aggregation_preserves_value():
    """验证十进制求和聚合与序列化保持精确数值。"""
    assert aggregate(["0.1", "0.2"], "sum") == Decimal("0.3")
    assert wire_value(aggregate(["0.1", "0.2"], "sum")) == "0.3"


def test_empty_is_not_zero_except_count():
    """验证空值聚合除计数外不转为零并格式化为占位符。"""
    assert aggregate([None], "avg") is None
    assert aggregate([None], "count") == 0
    assert format_number(None) == "—"


def test_unknown_metric_reference_rejected():
    """验证模板校验拒绝未定义的指标引用。"""
    template = TemplateBody(
        name="月报",
        metrics=[MetricDef(name="派生", mode="expr", expr="{不存在}+1")],
    )
    result = validate_template(template)
    assert not result.is_valid
    assert "未定义" in result.issues[0].message


def test_metric_cycle_rejected():
    """验证模板校验拒绝存在循环依赖的指标定义。"""
    template = TemplateBody(
        name="月报",
        metrics=[
            MetricDef(name="甲", mode="expr", expr="{乙}"),
            MetricDef(name="乙", mode="expr", expr="{甲}"),
        ],
    )
    result = validate_template(template)
    assert not result.is_valid
    assert "循环" in result.issues[0].message


def test_incomplete_chip_is_saveable_with_warning():
    """验证未配置完成的指标引用节点允许保存并给出非阻塞警告。"""
    template = TemplateBody(
        name="月报",
        doc_json=DocumentNode(
            type="doc", content=[DocumentNode(type="metricRef")]
        ),
    )
    result = validate_template(template)
    assert result.is_valid
    assert result.issues[0].is_blocking is False


def test_node_paths_include_table_cells():
    """验证文档节点遍历路径包含表格单元格层级。"""
    root = DocumentNode(
        type="doc",
        content=[
            DocumentNode(
                type="table",
                content=[
                    DocumentNode(
                        type="tableRow",
                        content=[
                            DocumentNode(
                                type="tableCell",
                                content=[DocumentNode(type="metricRef")],
                            )
                        ],
                    )
                ],
            )
        ],
    )
    found = list(walk_nodes(root))
    assert found[-1][0] == "content.0.content.0.content.0.content.0"


def test_a_number_rounded_to_zero_loses_its_sign():
    """验证四舍五入后为零的负数去掉负号显示。"""
    assert format_number("-0.026", 1) == "0.0"
    assert format_number("-0.4", 0, "kW") == "0kW"
    assert format_number("-0.06", 1) == "-0.1"
    assert format_number("-1.26", 1) == "-1.3"


def test_template_accepts_two_thousand_metrics():
    """验证模板允许包含两千个指标定义。"""
    metrics = [
        MetricDef(name=f"变量{index}", mode="expr", expr="1")
        for index in range(2000)
    ]
    assert len(TemplateBody(name="月报", metrics=metrics).metrics) == 2000


def test_template_rejects_metrics_over_limit():
    """验证模板拒绝超过数量上限的指标定义。"""
    metrics = [
        MetricDef(name=f"变量{index}", mode="expr", expr="1")
        for index in range(2001)
    ]
    with pytest.raises(ValidationError):
        TemplateBody(name="月报", metrics=metrics)
