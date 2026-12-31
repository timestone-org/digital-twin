"""报告派生表达式的错误传播、出稿拦截与十进制精度契约。"""

from datetime import UTC, datetime
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.report.test_api_binding import api_snapshot, api_template
from unit.report.test_api_worker import assemble_worker

from platform_server.apps.dataset.services import (
    ColumnSpec,
    EffectiveRow,
    report_formula,
)
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.api_source import ReportApiColumn
from platform_server.apps.report.schemas.document import DocumentNode, MetricDef
from platform_server.apps.report.schemas.preview import MetricValue
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services import worker
from platform_server.apps.report.services.aggregation import (
    format_value,
    formula_values,
    wire_value,
)
from platform_server.apps.report.services.metrics import PreviewContext
from platform_server.apps.report.services.preview import (
    UNAVAILABLE_TEXT,
    preview,
)
from platform_server.apps.report.services.source import SourceData
from platform_server.apps.report.services.worker import _require_complete


def derived_template(
    metrics: list[MetricDef], nodes: list[DocumentNode]
) -> TemplateBody:
    """构造含指定指标与段落节点的测试模板。

    Args: metrics, nodes。
    """
    return TemplateBody(
        name="表达式核对报告",
        metrics=metrics,
        doc_json=DocumentNode(
            type="doc",
            content=[DocumentNode(type="paragraph", content=nodes)],
        ),
    )


def number_api_context(
    values: dict[str, Decimal],
    metrics: list[MetricDef],
    nodes: list[DocumentNode],
) -> PreviewContext:
    """构造带数值型接口快照数据的预览上下文。

    Args: values, metrics, nodes。
    """
    body = api_template(
        metrics=metrics,
        doc_json=DocumentNode(
            type="doc",
            content=[DocumentNode(type="paragraph", content=nodes)],
        ),
    )
    body.api_sources[0].columns = [
        ReportApiColumn(
            key=key, name=key, pointer=f"/{key}", data_type="number"
        )
        for key in values
    ]
    data = SourceData(
        rows=(
            EffectiveRow(
                ts=datetime(2026, 8, 1, tzinfo=UTC),
                source="api:energy",
                values=dict(values),
            ),
        ),
        columns=tuple(ColumnSpec(key, key, "number", "") for key in values),
        is_truncated=False,
    )
    return PreviewContext(body, "2026-09", "UTC", api_data={"api:energy": data})


@pytest.mark.parametrize(
    "expression",
    [
        "{分子}/{分母}",
        "SQRT({负数})",
        "LN({分母})",
        "LOG10({分母})",
        "MOD({分子}, {分母})",
        "EXP(100000)",
        "POW(10, 400)",
        "ASIN(2)",
    ],
    ids=[
        "div_by_zero",
        "sqrt_negative",
        "ln_zero",
        "log10_zero",
        "mod_zero",
        "exp_overflow",
        "pow_overflow",
        "asin_domain",
    ],
)
async def test_failed_derived_expression_sets_error_propagates_and_blocks_word(
    expression: str,
) -> None:
    """验证派生表达式求值失败时向引用链传播错误并阻止出稿。

    Args: expression。
    """
    body = derived_template(
        metrics=[
            MetricDef(name="分子", mode="expr", expr="10"),
            MetricDef(name="分母", mode="expr", expr="0"),
            MetricDef(name="负数", mode="expr", expr="-1"),
            MetricDef(name="失败指标", mode="expr", expr=expression),
            MetricDef(name="下游指标", mode="expr", expr="{失败指标} + 1"),
        ],
        nodes=[
            DocumentNode(type="metricRef", attrs={"expr": "{失败指标}"}),
            DocumentNode(type="metricRef", attrs={"expr": "{下游指标}"}),
            DocumentNode(
                type="condText",
                attrs={"expr": "IF({下游指标} > 0, '高', '低')"},
            ),
        ],
    )
    async with AsyncSession() as session:
        result = await preview(session, PreviewContext(body, "2026-09", "UTC"))
    by_name = {metric.name: metric for metric in result.metrics}
    assert by_name["失败指标"].value is None
    assert by_name["失败指标"].value_kind == "empty"
    assert by_name["失败指标"].error
    assert by_name["下游指标"].value is None
    assert by_name["下游指标"].error == "所引用指标取数失败"
    assert result.nodes["content.0.content.0"].text == UNAVAILABLE_TEXT
    assert result.nodes["content.0.content.1"].text == UNAVAILABLE_TEXT
    assert result.nodes["content.0.content.2"].text == UNAVAILABLE_TEXT
    assert not result.is_valid
    with pytest.raises(ReportInvalid, match="数据检查未通过"):
        _require_complete(result)


@pytest.mark.parametrize(
    ("node_type", "expression"),
    [
        ("metricRef", "{分子}/{分母}"),
        ("metricRef", "SQRT(-1)"),
        ("metricRef", "LN(0)"),
        ("condText", "IF({分子}/{分母} > 1, '高', '低')"),
    ],
    ids=[
        "inline_div_zero",
        "inline_sqrt_negative",
        "inline_ln_zero",
        "inline_cond_div_zero",
    ],
)
async def test_inline_expression_domain_failure_renders_unavailable_and_blocks(
    node_type: str, expression: str
) -> None:
    """验证内联表达式定义域错误渲染不可用占位符并阻止出稿。

    Args: node_type, expression。
    """
    body = derived_template(
        metrics=[
            MetricDef(name="分子", mode="expr", expr="10"),
            MetricDef(name="分母", mode="expr", expr="0"),
        ],
        nodes=[DocumentNode(type=node_type, attrs={"expr": expression})],
    )
    async with AsyncSession() as session:
        result = await preview(session, PreviewContext(body, "2026-09", "UTC"))
    assert result.nodes["content.0.content.0"].text == UNAVAILABLE_TEXT
    assert not result.is_valid
    assert result.warnings
    with pytest.raises(ReportInvalid, match="数据检查未通过"):
        _require_complete(result)


async def test_worker_blocks_word_generation_on_derived_divide_by_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证派生指标除零时消费者中止文档生成并标记任务失败。

    Args: monkeypatch。
    """
    consumer, row, _sessions, pool, completed = assemble_worker(monkeypatch)
    body = api_template(
        metrics=[
            MetricDef(name="分母", table="api:energy", key="value", agg="sum"),
            MetricDef(name="比率", mode="expr", expr="100 / {分母}"),
        ],
        doc_json=DocumentNode(
            type="doc",
            content=[
                DocumentNode(
                    type="paragraph",
                    content=[
                        DocumentNode(type="metricRef", attrs={"expr": "{比率}"})
                    ],
                )
            ],
        ),
    )
    row.snapshot_json = body.model_dump(mode="json")
    zero_snapshot = api_snapshot(1)
    zero_snapshot["api:energy"].rows[0].values["value"] = Decimal("0")
    monkeypatch.setattr(
        worker, "fetch_api_sources", AsyncMock(return_value=zero_snapshot)
    )
    await consumer._handle(
        {
            "envelope_version": "1",
            "traceparent": (
                "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01"
            ),
            "render_id": str(row.id),
        }
    )
    pool.run.assert_not_awaited()
    changes = completed.await_args.args[2]
    assert changes["status"] == "failed"
    assert "数据检查未通过" in changes["error"]


async def test_decimal_addition_and_cond_text_equality_stay_exact() -> None:
    """验证十进制加法与条件文本等值判断保持精确结果。"""
    context = number_api_context(
        {"first": Decimal("0.1"), "second": Decimal("0.2")},
        metrics=[
            MetricDef(
                name="甲", table="api:energy", key="first", mode="latest"
            ),
            MetricDef(
                name="乙", table="api:energy", key="second", mode="latest"
            ),
            MetricDef(name="合计", mode="expr", expr="{甲} + {乙}"),
        ],
        nodes=[
            DocumentNode(
                type="metricRef", attrs={"expr": "{合计}", "precision": None}
            ),
            DocumentNode(
                type="metricRef",
                attrs={"expr": "{甲} + {乙}", "precision": None},
            ),
            DocumentNode(
                type="condText",
                attrs={"expr": "IF({甲} + {乙} == 0.3, '相等', '不等')"},
            ),
            DocumentNode(
                type="condText",
                attrs={"expr": "IF({合计} == 0.3, '一致', '偏差')"},
            ),
        ],
    )
    async with AsyncSession() as session:
        result = await preview(session, context)
    by_name = {metric.name: metric for metric in result.metrics}
    assert by_name["合计"].value == "0.3"
    assert result.nodes["content.0.content.0"].text == "0.3"
    assert result.nodes["content.0.content.1"].text == "0.3"
    assert result.nodes["content.0.content.2"].text == "相等"
    assert result.nodes["content.0.content.3"].text == "一致"
    assert result.is_valid


async def test_high_precision_decimal_math_and_comparison_stay_exact() -> None:
    """验证高精度大数运算与比较不受浮点精度损失影响。"""
    context = number_api_context(
        {
            "large": Decimal("9007199254740993.125"),
            "delta": Decimal("0.125"),
            "other": Decimal("9007199254740992.000"),
        },
        metrics=[
            MetricDef(
                name="大数", table="api:energy", key="large", mode="latest"
            ),
            MetricDef(
                name="增量", table="api:energy", key="delta", mode="latest"
            ),
            MetricDef(
                name="基准", table="api:energy", key="other", mode="latest"
            ),
            MetricDef(name="结果", mode="expr", expr="{大数} + {增量}"),
        ],
        nodes=[
            DocumentNode(
                type="metricRef", attrs={"expr": "{结果}", "precision": None}
            ),
            DocumentNode(
                type="condText",
                attrs={"expr": "IF({大数} > {基准}, '大于', '不大于')"},
            ),
        ],
    )
    async with AsyncSession() as session:
        result = await preview(session, context)
    by_name = {metric.name: metric for metric in result.metrics}
    assert by_name["结果"].value == "9007199254740993.250"
    assert result.nodes["content.0.content.0"].text == "9007199254740993.250"
    assert result.nodes["content.0.content.1"].text == "大于"


def test_formula_values_preserve_decimal_without_float_conversion() -> None:
    """验证公式输入映射保留十进制类型而不转为浮点数。"""
    body = derived_template(
        metrics=[MetricDef(name="精确值", mode="expr", expr="0.1 + 0.2")],
        nodes=[],
    )
    assert body.metrics[0].name == "精确值"
    converted = formula_values(
        [
            report_metric("精确值", "9007199254740993.125"),
            report_metric("小值", "0.1"),
        ]
    )
    assert converted["精确值"] == Decimal("9007199254740993.125")
    assert isinstance(converted["精确值"], Decimal)
    assert converted["小值"] == Decimal("0.1")


def report_metric(name: str, value: str) -> MetricValue:
    """构造数值型指标结果样本。

    Args: name, value。
    """
    return MetricValue(name=name, value=value, value_kind="number")


@pytest.mark.parametrize(
    ("value", "unit", "expected"),
    [
        (Decimal("0.0000001"), "", "0.0000001"),
        (Decimal("1E-7"), " kWh", "0.0000001 kWh"),
        (Decimal("1E+3"), "", "1000"),
        (Decimal("100.00"), "", "100.00"),
        (Decimal("-0.0"), "", "0"),
        (Decimal("-0"), "", "0"),
        ("1E-7", "", "0.0000001"),
        ("1E+3", "", "1000"),
        ("正常", "", "正常"),
    ],
)
def test_format_value_with_null_precision_uses_plain_decimal_without_neg_zero(
    value: object, unit: str, expected: str
) -> None:
    """验证空精度格式化输出普通十进制字符串并消除负零。

    Args: value, unit, expected。
    """
    assert format_value(value, "number", precision=None, unit=unit) == expected


def test_wire_value_normalizes_negative_zero_and_avoids_scientific() -> None:
    """验证序列化数值消除负零并避免科学计数法表示。"""
    assert wire_value(Decimal("-0.0")) == "0"
    assert wire_value(Decimal("-0")) == "0"
    assert wire_value(Decimal("0.0000001")) == "0.0000001"
    assert wire_value(Decimal("1E+3")) == "1000"
    assert wire_value(Decimal("12.340")) == "12.340"


async def test_null_precision_preview_and_api_samples_avoid_scientific() -> (
    None
):
    """验证预览节点与接口样本在空精度下均避免科学计数法与负零。"""
    context = number_api_context(
        {
            "tiny": Decimal("0.0000001"),
            "scaled": Decimal("1E+3"),
            "neg_zero": Decimal("-0.0"),
        },
        metrics=[
            MetricDef(
                name="极小", table="api:energy", key="tiny", mode="latest"
            ),
            MetricDef(
                name="千位", table="api:energy", key="scaled", mode="latest"
            ),
            MetricDef(
                name="负零", table="api:energy", key="neg_zero", mode="latest"
            ),
        ],
        nodes=[
            DocumentNode(
                type="metricRef", attrs={"expr": "{极小}", "precision": None}
            ),
            DocumentNode(
                type="metricRef", attrs={"expr": "{千位}", "precision": None}
            ),
            DocumentNode(
                type="metricRef", attrs={"expr": "{负零}", "precision": None}
            ),
        ],
    )
    async with AsyncSession() as session:
        result = await preview(session, context)
    assert result.nodes["content.0.content.0"].text == "0.0000001"
    assert result.nodes["content.0.content.1"].text == "1000"
    assert result.nodes["content.0.content.2"].text == "0"
    assert result.api_results[0].rows == [["0.0000001", "1000", "0"]]


def test_report_formula_evaluates_decimal_precision_without_float_noise() -> (
    None
):
    """验证公式引擎返回无浮点误差的十进制计算结果。"""
    result = report_formula.evaluate_metrics(
        "{甲} + {乙}", {"甲": Decimal("0.1"), "乙": Decimal("0.2")}
    )
    assert result == Decimal("0.3")
    assert isinstance(result, Decimal)
