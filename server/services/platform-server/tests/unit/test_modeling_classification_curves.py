"""验证分类评估概率侧曲线（ROC / PR / 校准）与阈值网格契约。

参见 docs/MODELING_RESULT_VIEW_DESIGN.md §13.3。
"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    OperatorBase,
    registry,
)
from platform_server.apps.modeling.operators.evalcurves import (
    GRID_POINTS,
    MULTICLASS_NOTE,
    NO_PROBABILITY_NOTE,
    ONE_SIDED_NOTE,
    Curves,
    ThresholdCount,
    calibration_items,
    curves_of,
    grid_items,
    pr_items,
    roc_items,
)
from platform_server.apps.modeling.operators.frame import ROLE_TARGET
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES

type Row = tuple[float, float, float]  # 真实标签、预测标签、正类概率

HOUR_MS = 3_600_000  # 每小时毫秒数
YEAR_ROWS = 366 * 24  # 全年逐时最大测试行数
HAND: tuple[Row, ...] = (  # 人工验算基准四行样本
    (1.0, 1.0, 0.9),
    (0.0, 1.0, 0.8),
    (1.0, 0.0, 0.4),
    (0.0, 0.0, 0.1),
)
HAND_AUC = 0.75  # 基准样本预期 AUC
HAND_AP = 5 / 6  # 基准样本预期 AP
SKEWED: tuple[Row, ...] = tuple(  # 正类占比非对称测试样本
    (
        1.0 if seat in {5, 7, 9} else 0.0,
        1.0 if seat >= 5 else 0.0,
        seat / 10.0 + 0.05,
    )
    for seat in range(10)
)
SKEWED_POSITIVE_RATE = 0.3  # 非对称样本正类占比


def scored(
    rows: tuple[Row, ...],
    *,
    has_proba: bool = True,
    dtype: str = "number",
    has_class_metadata: bool = True,
) -> Frame:
    """构造包含可选正类概率列的打分帧。

    Args: rows, has_proba, dtype, has_class_metadata。
    """
    columns = [
        FrameColumn(key="y_true", name="真实值", dtype="number"),
        FrameColumn(key="y_pred", name="预测值", dtype="number"),
    ]
    if has_proba:
        columns.append(
            FrameColumn(
                key="y_proba",
                name="正类概率",
                dtype=dtype,
                probability_classes=(0.0, 1.0) if has_class_metadata else (),
            )
        )
    width = 3 if has_proba else 2
    return Frame(
        columns=tuple(columns),
        rows=tuple(row[:width] for row in rows),
        index=tuple(seat * HOUR_MS for seat in range(len(rows))),
    )


def ran(frame: Frame, **config: Any) -> OperatorBase:
    """运行分类评估算子并返回算子实例。Args: frame, config。"""
    operator, _ = registry.build("classification_metrics", config)
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"scored": frame})
    return operator


def block_of(blocks: tuple[ReportBlock, ...], title: str) -> ReportBlock:
    """按标题查找并返回对应报告块。Args: blocks, title。"""
    for block in blocks:
        if block.title == title:
            return block
    raise AssertionError(f"讲解里没有「{title}」这一块")


def titles_of(blocks: tuple[ReportBlock, ...]) -> list[str]:
    """提取报告块标题列表。Args: blocks。"""
    return [block.title for block in blocks]


def items_of(blocks: tuple[ReportBlock, ...], title: str) -> list[Any]:
    """提取指定报告块的条目列表。Args: blocks, title。"""
    payload: list[Any] = block_of(blocks, title).payload["items"]
    return payload


def notes_of(blocks: tuple[ReportBlock, ...], title: str) -> list[str]:
    """提取指定报告块的说明文本列表。Args: blocks, title。"""
    notes: list[dict[str, Any]] = (
        block_of(blocks, title).payload.get("notes") or []
    )
    return [str(note["text"]) for note in notes]


def stat_of(blocks: tuple[ReportBlock, ...], key: str) -> float | None:
    """读取概率评估报告块中的指定指标值。Args: blocks, key。"""
    for item in items_of(blocks, "概率评估"):
        if item["key"] == key:
            value: float | None = item["value"]
            return value
    raise AssertionError(f"概率评估里没有「{key}」")


def binary(count: int) -> tuple[Row, ...]:
    """构造指定行数的二分类测试打分样本。Args: count。"""
    return tuple(
        (
            float(seat % 2),
            1.0 if (seat + 0.5) / count >= 0.5 else 0.0,
            (seat + 0.5) / count,
        )
        for seat in range(count)
    )


def test_the_probability_side_adds_five_blocks_on_top_of_the_three() -> None:
    """验证含概率列的二分类评估额外输出五个概率报告块。"""
    assert titles_of(ran(scored(HAND)).report()) == [
        "评估口径",
        "分类指标",
        "类别分布",
        "概率评估",
        "ROC 曲线",
        "PR 曲线",
        "校准曲线",
        "阈值网格",
    ]


def test_the_curves_all_land_in_the_chart_zone_and_say_their_rank() -> None:
    """验证四张概率图位于图表区并显式声明主次标志。"""
    blocks = ran(scored(HAND)).report()
    for title in ("ROC 曲线", "PR 曲线", "校准曲线", "阈值网格"):
        block = block_of(blocks, title)
        assert block.zone == "charts"
        assert isinstance(block.payload["is_primary"], bool)
    assert block_of(blocks, "概率评估").zone == "stats"


def test_the_area_under_the_roc_is_the_hand_computed_three_quarters() -> None:
    """验证基准样本的 ROC AUC 与人工计算值一致。"""
    assert stat_of(ran(scored(HAND)).report(), "auc") == pytest.approx(HAND_AUC)


def test_the_average_precision_is_the_hand_computed_five_sixths() -> None:
    """验证基准样本的平均精确率 AP 与人工计算值一致。"""
    made = stat_of(ran(scored(HAND)).report(), "average_precision")
    assert made == pytest.approx(HAND_AP)


def test_the_positive_share_is_the_pr_baseline() -> None:
    """验证正类占比指标与 PR 曲线基线取值完全一致。"""
    blocks = ran(scored(SKEWED)).report()
    share = stat_of(blocks, "positive_rate")
    baseline = block_of(blocks, "PR 曲线").payload["baseline"]
    assert share == pytest.approx(SKEWED_POSITIVE_RATE)
    assert baseline == pytest.approx(SKEWED_POSITIVE_RATE)
    assert baseline != pytest.approx(0.5)
    assert baseline != pytest.approx(1 - SKEWED_POSITIVE_RATE)


def test_the_three_key_numbers_are_never_colour_banded() -> None:
    """验证概率评估关键指标不绑定评分色阶。"""
    for item in items_of(ran(scored(HAND)).report(), "概率评估"):
        assert item["score_kind"] == ""


def test_the_roc_curve_runs_from_the_origin_to_the_far_corner() -> None:
    """验证 ROC 曲线首尾端点覆盖 (0,0) 至 (1,1)。"""
    points = items_of(ran(scored(HAND)).report(), "ROC 曲线")
    assert (points[0]["fpr"], points[0]["tpr"]) == (0.0, 0.0)
    assert points[0]["threshold"] is None
    assert (points[-1]["fpr"], points[-1]["tpr"]) == (1.0, 1.0)


def test_every_roc_point_is_the_rate_pair_at_that_threshold() -> None:
    """验证各阈值下 ROC 曲线点与 FPR/TPR 计算值一致。"""
    points = items_of(ran(scored(HAND)).report(), "ROC 曲线")
    found = {point["name"]: point for point in points}
    assert found["0.900"]["fpr"] == pytest.approx(0.0)
    assert found["0.900"]["tpr"] == pytest.approx(0.5)
    assert found["0.800"]["fpr"] == pytest.approx(0.5)
    assert found["0.400"]["tpr"] == pytest.approx(1.0)


def test_the_pr_curve_starts_at_the_low_recall_end() -> None:
    """验证 PR 曲线由低召回率端延伸至高召回率端。"""
    points = items_of(ran(scored(HAND)).report(), "PR 曲线")
    assert points[0]["recall"] == pytest.approx(0.5)
    assert points[0]["precision"] == pytest.approx(1.0)
    assert points[-1]["recall"] == pytest.approx(1.0)
    assert points[-1]["precision"] == pytest.approx(0.5)


def test_the_threshold_grid_counts_add_up_to_the_row_count() -> None:
    """验证阈值网格每个点的混淆计数之和等于总样本数。"""
    rows = binary(200)
    grid = items_of(ran(scored(rows)).report(), "阈值网格")
    assert grid != []
    for point in grid:
        four = point["tp"] + point["fp"] + point["tn"] + point["fn"]
        assert four == len(rows)


def test_the_grid_counts_are_the_hand_computed_four_cells() -> None:
    """验证指定阈值处的网格混淆计数与人工计算一致。"""
    grid = {
        point["name"]: point
        for point in items_of(ran(scored(HAND)).report(), "阈值网格")
    }
    assert (grid["0.400"]["tp"], grid["0.400"]["fp"]) == (2, 1)
    assert (grid["0.400"]["tn"], grid["0.400"]["fn"]) == (1, 0)
    assert grid["0.400"]["value"] == pytest.approx(0.8)


def test_a_row_sitting_exactly_on_the_threshold_counts_as_positive() -> None:
    """验证概率等于阈值的样本计入正类预测。"""
    grid = {
        point["threshold"]: point
        for point in items_of(ran(scored(HAND)).report(), "阈值网格")
    }
    assert grid[0.9]["tp"] + grid[0.9]["fp"] == 1


def test_the_grid_marks_the_threshold_the_scoring_actually_stood_on() -> None:
    """验证阈值网格基线标记实际使用的分类阈值。"""
    blocks = ran(scored(HAND)).report()
    assert block_of(blocks, "阈值网格").payload["baseline"] == pytest.approx(
        0.8
    )


def test_the_area_is_computed_on_every_distinct_probability() -> None:
    """验证 AUC 基于全部去重概率点计算而不受网格抽样影响。"""
    rows = tuple((float(seat % 2), 1.0, seat / 200.0) for seat in range(100))
    blocks = ran(scored(rows)).report()
    assert stat_of(blocks, "auc") == pytest.approx(0.51)
    assert len(items_of(blocks, "阈值网格")) == GRID_POINTS


def test_the_roc_point_list_still_fits_the_item_cap() -> None:
    """验证抽样后的 ROC 曲线保留末尾 (1,1) 端点。"""
    points = items_of(ran(scored(binary(500))).report(), "ROC 曲线")
    assert len(points) == GRID_POINTS + 1
    assert (points[-1]["fpr"], points[-1]["tpr"]) == (1.0, 1.0)


def thick() -> tuple[Row, ...]:
    """构造包含稠密箱与稀疏箱的校准曲线测试样本。"""
    low = tuple((1.0 if seat == 0 else 0.0, 0.0, 0.05) for seat in range(10))
    high = tuple((0.0 if seat == 0 else 1.0, 1.0, 0.85) for seat in range(10))
    thin = tuple((1.0, 0.0, 0.35) for _ in range(5))
    return low + high + thin


def test_the_calibration_bins_pair_the_mean_guess_with_the_real_rate() -> None:
    """验证校准箱同时输出平均预测概率与实际正类率。"""
    bins = {
        item["name"]: item
        for item in items_of(ran(scored(thick())).report(), "校准曲线")
    }
    assert bins["0.0–0.1"]["predicted"] == pytest.approx(0.05)
    assert bins["0.0–0.1"]["actual"] == pytest.approx(0.1)
    assert bins["0.8–0.9"]["predicted"] == pytest.approx(0.85)
    assert bins["0.8–0.9"]["actual"] == pytest.approx(0.9)


def test_a_thin_calibration_bin_is_marked_so_it_can_be_drawn_hollow() -> None:
    """验证低样本量的校准箱标记稀疏标志。"""
    bins = {
        item["name"]: item
        for item in items_of(ran(scored(thick())).report(), "校准曲线")
    }
    assert bins["0.3–0.4"]["count"] == 5
    assert bins["0.3–0.4"]["is_sparse"] is True
    assert bins["0.0–0.1"]["count"] == 10
    assert bins["0.0–0.1"]["is_sparse"] is False


def test_the_empty_calibration_bins_are_left_out() -> None:
    """验证空校准箱不出现在输出列表中。"""
    names = [item["name"] for item in calibration_items((0.05,), (True,))]
    assert names == ["0.0–0.1"]


def test_the_f1_on_an_all_negative_threshold_is_undefined() -> None:
    """验证无定义阈值点处的 F1 返回 None。"""
    made = grid_items(
        Curves(
            grid=(
                ThresholdCount(0.9, 0, 0, 5, 0),
                ThresholdCount(0.8, 0, 0, 3, 2, is_all_negative=True),
                ThresholdCount(0.7, 0, 2, 3, 0),
                ThresholdCount(0.6, 0, 2, 1, 2),
            ),
            positives=2,
            negatives=3,
            auc=None,
            average_precision=None,
            positive_rate=0.4,
        )
    )
    assert [row["value"] for row in made] == [None, None, None, None]
    assert made[0]["tn"] == 5
    assert made[1]["name"] == "全判负类"


def test_all_negative_grid_f1_matches_classification_metrics_card() -> None:
    """验证全判负类时阈值网格 F1 与分类指标卡一致返回 None。"""
    blocks = ran(scored(((0.0, 0.0, 0.1), (1.0, 0.0, 0.4)))).report()
    card = {item["key"]: item["value"] for item in items_of(blocks, "分类指标")}
    grid = block_of(blocks, "阈值网格").payload
    marked = next(
        item for item in grid["items"] if item["threshold"] == grid["baseline"]
    )
    assert card["precision"] is None
    assert card["recall"] == pytest.approx(0.0)
    assert card["f1"] is None
    assert marked["name"] == "全判负类"
    assert marked["value"] is None


def test_a_single_class_test_set_refuses_to_draw_the_two_curves() -> None:
    """验证单类别测试集不生成 ROC 与 PR 曲线并给出提示。"""
    rows = tuple((1.0, 1.0, 0.2 + seat * 0.1) for seat in range(5))
    blocks = ran(scored(rows)).report()
    assert stat_of(blocks, "auc") is None
    assert stat_of(blocks, "average_precision") is None
    assert "ROC 曲线" not in titles_of(blocks)
    assert "PR 曲线" not in titles_of(blocks)
    assert ONE_SIDED_NOTE in notes_of(blocks, "概率评估")


def test_a_single_class_test_set_still_keeps_the_grid_and_calibration() -> None:
    """验证单类别测试集仍输出阈值网格与校准曲线。"""
    rows = tuple((1.0, 1.0, 0.2 + seat * 0.1) for seat in range(5))
    titles = titles_of(ran(scored(rows)).report())
    assert "阈值网格" in titles
    assert "校准曲线" in titles


def test_a_curve_with_no_negatives_is_not_drawn_as_a_perfect_line() -> None:
    """验证缺少负类时 ROC 与 PR 输出为空列表且保留网格。"""
    curves = curves_of((0.2, 0.6, 0.9), (True, True, True))
    assert pr_items(curves) == []
    assert roc_items(curves) == []
    assert grid_items(curves) != []


def test_all_the_same_probability_lands_exactly_on_the_random_line() -> None:
    """验证全部概率相同时 AUC 为 0.5 且 ROC 仅含首尾两点。"""
    rows = tuple((float(seat % 2), 1.0, 0.5) for seat in range(4))
    blocks = ran(scored(rows)).report()
    assert stat_of(blocks, "auc") == pytest.approx(0.5)
    assert len(items_of(blocks, "ROC 曲线")) == 2
    assert len(items_of(blocks, "阈值网格")) == 1


def test_a_one_row_test_set_says_the_two_numbers_are_undefined() -> None:
    """验证单行测试集 AUC 无定义但仍输出单点阈值网格。"""
    blocks = ran(scored(((1.0, 1.0, 0.7),))).report()
    assert stat_of(blocks, "auc") is None
    grid = items_of(blocks, "阈值网格")
    assert len(grid) == 1
    assert grid[0]["tp"] + grid[0]["fp"] + grid[0]["tn"] + grid[0]["fn"] == 1


def test_no_rows_at_all_produce_no_points_and_no_numbers() -> None:
    """验证空数据集下曲线、网格与汇总指标均为空或 None。"""
    curves = curves_of((), ())
    assert curves.grid == ()
    assert curves.auc is None
    assert curves.average_precision is None
    assert curves.positive_rate is None
    assert (roc_items(curves), pr_items(curves), grid_items(curves)) == (
        [],
        [],
        [],
    )
    assert calibration_items((), ()) == []


def multiclass() -> tuple[Row, ...]:
    """构造含概率列的三分类测试样本。"""
    return (
        (0.0, 0.0, 0.1),
        (0.0, 1.0, 0.6),
        (1.0, 1.0, 0.7),
        (1.0, 1.0, 0.8),
        (2.0, 2.0, 0.9),
    )


def test_multiclass_says_the_curves_need_two_classes() -> None:
    """验证多分类输入不出概率曲线并在评估口径中说明。"""
    blocks = ran(scored(multiclass())).report()
    assert titles_of(blocks) == ["评估口径", "分类指标", "类别分布"]
    assert notes_of(blocks, "评估口径") == [MULTICLASS_NOTE]


def test_a_scored_frame_without_the_column_says_so_in_its_own_words() -> None:
    """验证缺少概率列时输出专属说明且与多分类说明区分。"""
    blocks = ran(scored(HAND, has_proba=False)).report()
    assert titles_of(blocks) == ["评估口径", "分类指标", "类别分布"]
    assert notes_of(blocks, "评估口径") == [NO_PROBABILITY_NOTE]
    assert MULTICLASS_NOTE != NO_PROBABILITY_NOTE


def test_a_probability_column_with_a_hole_is_treated_as_missing() -> None:
    """验证概率列含空值时回退为缺概率列提示并保留分类指标。"""
    frame = scored(HAND)
    holed = Frame(
        columns=frame.columns,
        rows=((1.0, 1.0, None), *frame.rows[1:]),
        index=frame.index,
    )
    blocks = ran(holed).report()
    assert notes_of(blocks, "评估口径") == [NO_PROBABILITY_NOTE]
    assert items_of(blocks, "分类指标") != []


def test_a_non_numeric_probability_column_does_not_kill_the_step() -> None:
    """验证非数值概率列不影响基础评估并提示缺概率列。"""
    blocks = ran(scored(HAND, dtype="string")).report()
    assert notes_of(blocks, "评估口径") == [NO_PROBABILITY_NOTE]


def test_a_binary_run_with_curves_says_nothing_about_missing_ones() -> None:
    """验证二分类概率评估正常时评估口径不输出缺失提示。"""
    assert notes_of(ran(scored(HAND)).report(), "评估口径") == []


def test_the_worst_probability_load_still_fits_the_report_budget() -> None:
    """验证全年逐时最大概率负载下报告满足字节预算且无丢块。"""
    operator = ran(scored(binary(YEAR_ROWS)))
    report = report_budget.fit_report(operator.report())
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES


def trained() -> Frame:
    """构造线性可分的二分类训练测试帧。"""
    return Frame(
        columns=(
            FrameColumn(key="温度", name="温度", dtype="number"),
            FrameColumn(
                key="是否超标",
                name="是否超标",
                dtype="number",
                role=ROLE_TARGET,
            ),
        ),
        rows=tuple(
            (20.0 + seat * 0.5, 1.0 if seat * 0.5 > 10.0 else 0.0)
            for seat in range(48)
        ),
        index=tuple(seat * HOUR_MS for seat in range(48)),
    )


def marked_at(threshold: float) -> tuple[ReportBlock, ...]:
    """按指定阈值运行逻辑回归并生成分类评估报告。Args: threshold。"""
    model, _ = registry.build(
        "logistic_regression", {"positive_threshold": threshold}
    )
    model.bind_runtime(tz_offset_minutes=480, split_plan=None)
    frame = trained()
    made = model.run({"train": frame, "test": frame})["scored"]
    assert isinstance(made, Frame)
    return ran(made).report()


def test_the_curves_come_out_of_a_real_logistic_run() -> None:
    """验证真实逻辑回归输出可直接驱动概率曲线报告生成。"""
    blocks = marked_at(0.5)
    assert "ROC 曲线" in titles_of(blocks)
    assert stat_of(blocks, "auc") == pytest.approx(1.0)
    assert notes_of(blocks, "评估口径") == []


def test_the_grid_marker_follows_the_threshold_the_model_used() -> None:
    """验证阈值网格基线随模型配置阈值同步移动。"""
    low = block_of(marked_at(0.3), "阈值网格").payload["baseline"]
    high = block_of(marked_at(0.7), "阈值网格").payload["baseline"]
    assert low >= 0.3
    assert high >= 0.7
    assert low <= high
