"""验证服务端数据分析工具的算子契约、缺失值处理与异常输入拒绝。"""

from typing import Any, cast

import pytest

from knowledge_server.apps.chat.services.tools.analysis import (
    COMPUTE,
    AnalysisTools,
)
from llmcore.tools.ports import UnknownTool


async def _run(arguments: dict[str, Any]) -> dict[str, Any]:
    """调用数据分析工具并断言返回字典结构。

    Args: arguments。
    """
    result = await AnalysisTools().run(COMPUTE, arguments)
    assert isinstance(result, dict)
    return cast("dict[str, Any]", result)


async def test_summary_distinguishes_missing_and_zero_values() -> None:
    """验证汇总算子正确区分缺失值与合法零值并统计极值标签。"""
    out = await _run(
        {
            "operation": "summary",
            "labels": ["D1", "D2", "D3", "D4", "D5"],
            "series": [
                {
                    "name": "3#冷机功率",
                    "values": [180.0, None, 0.0, 200.0, 190.0],
                }
            ],
        }
    )
    row = out["results"][0]  # type: ignore[index]  # 理由：单测校验工具字典结构
    assert row["valid_count"] == 4
    assert row["missing_count"] == 1
    assert row["zero_count"] == 1
    assert row["sum"] == 570.0
    assert row["avg"] == 142.5
    assert row["nonzero_avg"] == 190.0
    assert row["min"] == 0.0
    assert row["min_label"] == "D3"
    assert row["max"] == 200.0
    assert row["max_label"] == "D4"


async def test_summary_all_missing_returns_null_stats() -> None:
    """验证全缺失序列汇总返回空统计值与准确缺失计数。"""
    out = await _run(
        {
            "operation": "summary",
            "series": [{"name": "故障点位", "values": [None, None]}],
        }
    )
    row = out["results"][0]  # type: ignore[index]  # 理由：单测校验工具字典结构
    assert row["valid_count"] == 0
    assert row["missing_count"] == 2
    assert row["avg"] is None
    assert row["nonzero_avg"] is None


async def test_weighted_ratio_computes_cop_and_excess_energy() -> None:
    """验证加权比值算子剔除无效配对并计算目标超额消耗。"""
    out = await _run(
        {
            "operation": "weighted_ratio",
            "numerator": [1029.0, 1066.0, None, 453.6, 0.0],
            "denominator": [245.0, 260.0, 200.0, 108.0, 150.0],
            "scale_hours": 24,
            "target_ratio": 5.2,
        }
    )
    assert out["valid_pairs"] == 3
    assert out["skipped_pairs"] == 2
    assert out["total_numerator"] == round((1029.0 + 1066.0 + 453.6) * 24, 2)
    assert out["total_denominator"] == round((245.0 + 260.0 + 108.0) * 24, 2)
    assert out["weighted_ratio"] == round(2548.6 / 613.0, 4)
    assert out["excess_denominator"] > 0  # type: ignore[operator]  # 理由：单测校验正超额


async def test_weighted_ratio_handles_no_valid_pairs() -> None:
    """验证无有效正值配对时加权比值返回空结果。"""
    out = await _run(
        {
            "operation": "weighted_ratio",
            "numerator": [None, 0.0],
            "denominator": [100.0, 100.0],
        }
    )
    assert out["valid_pairs"] == 0
    assert out["weighted_ratio"] is None


async def test_period_change_handles_normal_and_zero_baseline() -> None:
    """验证同环比算子处理正常基期与零基期边界。"""
    normal = await _run(
        {"operation": "period_change", "current": 88400, "baseline": 68000}
    )
    assert normal["delta"] == 20400.0
    assert normal["change_pct"] == 30.0

    zero_base = await _run(
        {"operation": "period_change", "current": 100, "baseline": 0}
    )
    assert zero_base["change_pct"] is None


async def test_compare_series_detects_joint_low_and_high_load_periods() -> None:
    """验证多序列对比算子识别共同低负荷与高负荷重叠时段。"""
    out = await _run(
        {
            "operation": "compare_series",
            "labels": ["12-11", "12-12", "12-13", "12-14", "12-15"],
            "low_threshold": 160,
            "high_threshold": 250,
            "series": [
                {"name": "1#冷机", "values": [210, 260, 115, 120, None]},
                {"name": "2#冷机", "values": [245, 278, 108, 112, 260]},
            ],
        }
    )
    assert out["all_below_threshold_labels"] == ["12-13", "12-14"]
    assert out["all_below_threshold_count"] == 2
    assert out["all_above_threshold_labels"] == ["12-12"]


async def test_correlation_ignores_missing_and_handles_constant() -> None:
    """验证相关性算子忽略缺失配对并处理零方差与样本不足情况。"""
    corr = await _run(
        {
            "operation": "correlation",
            "series": [
                {"name": "湿球温度", "values": [20.0, 24.0, 21.0, 26.0, None]},
                {"name": "COP", "values": [5.0, 3.8, 4.6, 3.5, 4.9]},
            ],
        }
    )
    assert corr["valid_pairs"] == 4
    assert corr["pearson_r"] == -0.9889

    const_corr = await _run(
        {
            "operation": "correlation",
            "series": [
                {"name": "恒定", "values": [5.0, 5.0, 5.0]},
                {"name": "变化", "values": [1.0, 2.0, 3.0]},
            ],
        }
    )
    assert const_corr["pearson_r"] is None

    short_corr = await _run(
        {
            "operation": "correlation",
            "series": [
                {"name": "A", "values": [1.0, None]},
                {"name": "B", "values": [2.0, 3.0]},
            ],
        }
    )
    assert short_corr["pearson_r"] is None


async def test_anomaly_detect_supports_threshold_iqr_and_zscore() -> None:
    """验证异常检测算子支持阈值、四分位距与标准分三种模式。"""
    threshold = await _run(
        {
            "operation": "anomaly_detect",
            "method": "threshold",
            "low_threshold": 4.2,
            "high_threshold": 6.0,
            "labels": ["T1", "T2", "T3", "T4"],
            "series": [{"name": "COP", "values": [5.1, 3.8, None, 6.4]}],
        }
    )
    assert threshold["missing_labels"] == ["T3"]
    assert threshold["anomaly_count"] == 2

    iqr = await _run(
        {
            "operation": "anomaly_detect",
            "method": "iqr",
            "series": [
                {
                    "name": "功率",
                    "values": [100, 102, 101, 103, 99, 100, 101, 300],
                }
            ],
        }
    )
    assert iqr["anomaly_count"] == 1

    zscore = await _run(
        {
            "operation": "anomaly_detect",
            "method": "zscore",
            "z_threshold": 2.0,
            "series": [
                {
                    "name": "功率",
                    "values": [10, 10, 10, 10, 10, 10, 10, 10, 10, 100],
                }
            ],
        }
    )
    assert zscore["anomaly_count"] == 1


async def test_unit_convert_handles_energy_pressure_and_temperature() -> None:
    """验证单位换算算子支持能量、压力与温度换算并保留缺失值。"""
    energy = await _run(
        {
            "operation": "unit_convert",
            "values": [35.2, None, 61.5],
            "from_unit": "万kWh",
            "to_unit": "kWh",
        }
    )
    assert energy["values"] == [352000.0, None, 615000.0]

    pressure = await _run(
        {
            "operation": "unit_convert",
            "values": [1.15],
            "from_unit": "MPa",
            "to_unit": "kPa",
        }
    )
    assert pressure["values"] == [1150.0]

    temperature = await _run(
        {
            "operation": "unit_convert",
            "values": [0.0, 100.0],
            "from_unit": "℃",
            "to_unit": "℉",
        }
    )
    assert temperature["values"] == [32.0, 212.0]


@pytest.mark.parametrize(
    ("name", "args"),
    [
        ("analysis.other", {"operation": "summary"}),
        (COMPUTE, {"operation": "eval"}),
        (COMPUTE, {"operation": "summary", "series": []}),
        (
            COMPUTE,
            {
                "operation": "weighted_ratio",
                "numerator": [1.0, 2.0],
                "denominator": [1.0],
            },
        ),
        (
            COMPUTE,
            {
                "operation": "weighted_ratio",
                "numerator": [1.0],
                "denominator": [1.0],
                "scale_hours": -1,
            },
        ),
        (
            COMPUTE,
            {
                "operation": "correlation",
                "series": [
                    {"name": "A", "values": [1.0, 2.0]},
                    {"name": "B", "values": [1.0]},
                ],
            },
        ),
        (
            COMPUTE,
            {
                "operation": "anomaly_detect",
                "method": "threshold",
                "series": [{"name": "A", "values": [1.0, 2.0]}],
            },
        ),
        (
            COMPUTE,
            {
                "operation": "unit_convert",
                "values": [1.0],
                "from_unit": "kWh",
                "to_unit": "MPa",
            },
        ),
        (
            COMPUTE,
            {
                "operation": "period_change",
                "current": True,
                "baseline": 10,
            },
        ),
    ],
)
async def test_invalid_inputs_raise_recoverable_tool_error(
    name: str, args: dict[str, object]
) -> None:
    """验证非法工具名或参数触发可恢复工具异常。

    Args: name, args。
    """
    with pytest.raises(UnknownTool):
        await AnalysisTools().run(name, args)


async def test_weighted_ratio_rejects_series_with_actionable_hint() -> None:
    """验证加权比值误传 series 时返回明确的顶层数组修正提示。"""
    with pytest.raises(UnknownTool, match="不要传 series"):
        await AnalysisTools().run(
            COMPUTE,
            {
                "operation": "weighted_ratio",
                "series": [{"name": "A", "values": [1.0, 2.0]}],
            },
        )
