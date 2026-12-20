"""验证线性回归结果图表的数据映射、抽样与体积预算。"""

from collections.abc import Sequence
from dataclasses import replace
from typing import Any

import pytest

from platform_server.apps.modeling.operators.frame import Frame, matrix_of
from platform_server.apps.modeling.operators.linearreport import (
    Trained,
    linear_blocks,
)
from platform_server.apps.modeling.operators.reporting import (
    MAX_CLOUD_POINTS,
    ReportBlock,
)
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES
from unit.modeling_fakes import hints_of
from unit.test_modeling_linear_report import (
    LOAD,
    TARGET,
    WARM,
    WIDE_COLUMNS,
    YEAR_ROWS,
    blocks_of,
    frame_of,
    linear_columns,
    warm_of,
    wide_columns,
)

LONG_ROWS = 800  # 抽样场景总行数
LONG_TEST_ROWS = 240  # 抽样场景测试段行数
LIFT = 40.0  # 测试段目标值抬高偏移量
SHORT_ROWS = 40  # 常规场景总行数
SHORT_TEST_ROWS = 12  # 常规场景测试段行数


def charts_of(blocks: Sequence[ReportBlock]) -> list[ReportBlock]:
    """③ 区那几块，按摆出来的先后。

    Args: blocks。
    """
    return [block for block in blocks if block.zone == "charts"]


def cloud_of(blocks: Sequence[ReportBlock], title: str) -> dict[str, Any]:
    """某一张散点图那一包。

    Args: blocks, title。
    """
    block = next(one for one in blocks if one.title == title)
    clouds: Any = block.payload["clouds"]
    return clouds[0]


def trained_of(train: Frame, test: Frame) -> Trained:
    """构造已拟合的线性回归训练结果对象。

    Args: train, test。
    """
    coef = {WARM: 2.0, LOAD: 3.0}
    rows = matrix_of(test, (WARM, LOAD))
    return Trained(
        train=train,
        test=test,
        keys=(WARM, LOAD),
        target=TARGET,
        predicted=[
            5.0 + coef[WARM] * row[0] + coef[LOAD] * row[1] for row in rows
        ],
        coef=coef,
        intercept=5.0,
        use_intercept=True,
        method="none",
    )


def lifted_columns(rows: int) -> dict[str, list[float]]:
    """严格线性的三列，靠后那一段整体抬高——测试段因此有一整片正残差。

    Args: rows。
    """
    columns = linear_columns(rows)
    train_rows = rows - round(rows * 0.3)
    columns[TARGET] = [
        value + (0.0 if seat < train_rows else LIFT)
        for seat, value in enumerate(columns[TARGET])
    ]
    return columns


def test_the_least_squares_report_draws_three_pictures() -> None:
    """验证线性回归图表区输出两张主体散点图与一张辅图系数条。"""
    charts = charts_of(
        blocks_of("linear_regression", frame_of(lifted_columns(SHORT_ROWS)))
    )

    assert [block.title for block in charts] == [
        "残差对预测值",
        "真值对预测值",
        "每一列的系数",
    ]
    assert [block.payload["is_primary"] for block in charts] == [
        True,
        True,
        False,
    ]


def test_the_residual_picture_plots_the_residual_not_the_truth() -> None:
    """验证残差散点图纵轴展示真值与预测值之差。"""
    blocks = blocks_of(
        "linear_regression", frame_of(lifted_columns(SHORT_ROWS))
    )
    cloud = cloud_of(blocks, "残差对预测值")
    truth = cloud_of(blocks, "真值对预测值")
    points: Any = cloud["points"]

    assert cloud["mode"] == "residual"
    assert [point[0] for point in points] == [
        point[0] for point in truth["points"]
    ]
    for point, other in zip(points, truth["points"], strict=True):
        assert point[1] == pytest.approx(other[1] - other[0], abs=1e-3)
    assert all(point[1] == pytest.approx(LIFT, abs=1e-3) for point in points)


def test_the_truth_picture_plots_the_truth_against_the_prediction() -> None:
    """验证真值散点图以预测值为横轴、真值为纵轴。"""
    cloud = cloud_of(
        blocks_of("linear_regression", frame_of(lifted_columns(SHORT_ROWS))),
        "真值对预测值",
    )
    points: Any = cloud["points"]

    assert cloud["mode"] == "pairs"
    for point in points:
        assert point[1] == pytest.approx(point[0] + LIFT, abs=1e-3)


def test_the_pictures_name_their_axes_with_the_target_unit() -> None:
    """验证散点图坐标轴标签携带目标列单位。"""
    blocks = blocks_of(
        "linear_regression", frame_of(lifted_columns(SHORT_ROWS))
    )
    residual = cloud_of(blocks, "残差对预测值")
    truth = cloud_of(blocks, "真值对预测值")

    assert residual["x_label"] == "预测值（千瓦时）"
    assert residual["y_label"] == "残差（千瓦时）"
    assert truth["y_label"] == "真值（千瓦时）"


def test_the_pictures_sample_evenly_instead_of_taking_the_head() -> None:
    """验证散点超出上限时采用均匀抽样覆盖整段测试集。"""
    columns = linear_columns(LONG_ROWS)
    columns[TARGET] = [float(seat) for seat in range(LONG_ROWS)]
    blocks = blocks_of("linear_regression", frame_of(columns))
    points: Any = cloud_of(blocks, "真值对预测值")["points"]

    assert len(points) == MAX_CLOUD_POINTS
    assert points[0][1] == pytest.approx(float(LONG_ROWS - LONG_TEST_ROWS))
    assert points[-1][1] == pytest.approx(float(LONG_ROWS - 1))


def test_the_pictures_leave_out_the_rows_whose_truth_is_missing() -> None:
    """验证真值缺失的测试行不进入散点图。"""
    columns = lifted_columns(SHORT_ROWS)
    truth: list[float | None] = list(columns[TARGET])
    truth[SHORT_ROWS - 1] = None
    train = frame_of(columns)
    filled = linear_blocks(trained_of(train, train))
    holed = linear_blocks(
        trained_of(train, frame_of({**columns, TARGET: truth}))
    )

    assert len(cloud_of(filled, "真值对预测值")["points"]) == SHORT_ROWS
    assert len(cloud_of(holed, "真值对预测值")["points"]) == SHORT_ROWS - 1


def test_the_weight_picture_keeps_the_sign_of_every_coefficient() -> None:
    """验证系数图保留各特征系数的正负号。"""
    columns = linear_columns()
    columns[TARGET] = [
        2.0 * one - 3.0 * other
        for one, other in zip(columns[WARM], columns[LOAD], strict=True)
    ]
    blocks = blocks_of("linear_regression", frame_of(columns))
    items: Any = next(
        one for one in blocks if one.title == "每一列的系数"
    ).payload["items"]

    assert [item["name"] for item in items] == [WARM, LOAD]
    assert items[0]["value"] == pytest.approx(2.0)
    assert items[1]["value"] == pytest.approx(-3.0)


def test_the_weight_picture_says_when_the_bars_are_not_comparable() -> None:
    """验证仅在特征量纲差异显著时提示条长不代表重要性。"""
    wide = blocks_of("linear_regression", frame_of(linear_columns()))
    even = linear_columns()
    even[LOAD] = [warm_of(seat) + 1.0 for seat in range(len(even[WARM]))]
    even[TARGET] = [
        2.0 * one + 3.0 * other
        for one, other in zip(even[WARM], even[LOAD], strict=True)
    ]
    narrow = blocks_of("linear_regression", frame_of(even))

    assert [
        note
        for note in hints_of(
            next(one for one in wide if one.title == "每一列的系数")
        )
        if "不是重要性" in note
    ]
    assert not [
        note
        for note in hints_of(
            next(one for one in narrow if one.title == "每一列的系数")
        )
        if "不是重要性" in note
    ]


def test_the_worst_chart_load_still_fits_the_report_budget() -> None:
    """验证宽表大行数回归图表符合报告体积预算且不丢块。"""
    blocks = blocks_of("linear_regression", frame_of(wide_columns(YEAR_ROWS)))
    report = report_budget.fit_report(blocks)

    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES
    assert len(charts_of(blocks)) == 3
    assert len(cloud_of(blocks, "残差对预测值")["points"]) == MAX_CLOUD_POINTS
    assert (
        len(
            next(one for one in blocks if one.title == "每一列的系数").payload[
                "items"
            ]
        )
        == WIDE_COLUMNS - 1
    )


def test_a_prediction_list_out_of_step_with_the_frame_draws_nothing() -> None:
    """验证预测值与测试帧长度不一致时不绘制散点图。"""
    columns = lifted_columns(SHORT_ROWS)
    train = frame_of(columns)
    seen = trained_of(train, train)
    blocks = linear_blocks(replace(seen, predicted=seen.predicted[:-1]))

    assert [block.title for block in charts_of(blocks)] == ["每一列的系数"]


def test_a_run_with_no_usable_rows_draws_no_scatter_at_all() -> None:
    """验证测试段无有效真值时不绘制散点图但保留系数图。"""
    columns = lifted_columns(SHORT_ROWS)
    blank: list[float | None] = [None] * SHORT_ROWS
    blocks = linear_blocks(
        trained_of(frame_of(columns), frame_of({**columns, TARGET: blank}))
    )

    assert [block.title for block in charts_of(blocks)] == ["每一列的系数"]
