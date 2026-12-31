"""回归评估与分类评估报告的抽样口径、指标条目、残差分布及类别分布测试。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    MetricsPayload,
    OperatorBase,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.operators.evalstats import even_sample
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES

HOUR_MS = 3_600_000  # 单小时毫秒数
YEAR_ROWS = 366 * 24  # 闰年逐时测试集行数
MAX_SCATTER = 5000  # 散点抽样上限
MAX_BINS = 100  # 残差分布分桶上限


def scored(
    rows: tuple[tuple[float, float], ...], *, has_index: bool = False
) -> Frame:
    """构造含真实值与预测值列的打分帧。Args: rows, has_index。"""
    return Frame(
        columns=(
            FrameColumn(key="y_true", name="真实值", dtype="number"),
            FrameColumn(key="y_pred", name="预测值", dtype="number"),
        ),
        rows=rows,
        index=(
            tuple(seat * HOUR_MS for seat in range(len(rows)))
            if has_index
            else None
        ),
    )


def ran(code: str, frame: Frame, **config: Any) -> OperatorBase:
    """运行指定评估算子并返回算子实例。Args: code, frame, config。"""
    operator, _ = registry.build(code, config)
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"scored": frame})
    return operator


def block_of(blocks: tuple[ReportBlock, ...], title: str) -> ReportBlock:
    """按标题检索报告块。Args: blocks, title。"""
    for block in blocks:
        if block.title == title:
            return block
    raise AssertionError(f"讲解里没有「{title}」这一块")


def items_of(blocks: tuple[ReportBlock, ...], title: str) -> list[Any]:
    """返回指定报告块中的条目列表。Args: blocks, title。"""
    payload: list[Any] = block_of(blocks, title).payload["items"]
    return payload


def stages_of(blocks: tuple[ReportBlock, ...], title: str) -> dict[str, Any]:
    """返回指定行数报告块的漏斗阶段映射。Args: blocks, title。"""
    stages: list[dict[str, Any]] = block_of(blocks, title).payload["funnel"]
    return {stage["name"]: stage for stage in stages}


def straight(count: int) -> tuple[tuple[float, float], ...]:
    """生成固定残差为 1 的测试样本对。Args: count。"""
    return tuple((float(seat + 1), float(seat)) for seat in range(1, count + 1))


def test_a_step_that_never_ran_says_nothing() -> None:
    """验证未执行的回归评估算子返回空报告。"""
    operator, _ = registry.build("regression_metrics", {})
    assert operator.report() == ()


def test_the_five_metric_blocks_land_in_four_zones() -> None:
    """验证回归评估报告的五个块分布到四个区域。"""
    blocks = ran("regression_metrics", scored(straight(20))).report()
    assert [(block.kind, block.zone) for block in blocks] == [
        ("rows", "step"),
        ("breakdown", "stats"),
        ("bins", "charts"),
        ("breakdown", "table"),
        ("breakdown", "table"),
    ]


def test_the_scatter_scope_counts_the_points_it_gave_back() -> None:
    """验证散点抽样口径块准确记录抽样前后点数及上限。"""
    blocks = ran(
        "regression_metrics", scored(straight(30)), max_scatter_points=50
    ).report()
    counts = block_of(blocks, "散点抽样口径").payload
    assert counts["before"] == 30
    assert counts["after"] == 30
    assert counts["ratio_actual"] == 1.0
    assert stages_of(blocks, "散点抽样口径")["散点上限"]["value"] == 50


def test_the_scatter_keeps_the_last_row_instead_of_the_first_few() -> None:
    """验证散点抽样采用等距抽样并保留末行数据。"""
    frame = scored(straight(200))
    payload = ran("regression_metrics", frame, max_scatter_points=50).run(
        {"scored": frame}
    )["metrics"]
    assert isinstance(payload, MetricsPayload)
    assert len(payload.pairs) == 50
    assert payload.pairs[0] == (2.0, 1.0)
    assert payload.pairs[-1] == (201.0, 200.0)
    assert payload.pairs[1] == (6.0, 5.0)
    assert payload.is_truncated is True


def test_an_even_sample_spans_the_whole_row_range() -> None:
    """验证等距抽样覆盖序列首尾元素。"""
    assert even_sample(tuple(range(10)), 3) == (0, 4, 9)
    assert even_sample(tuple(range(3)), 10) == (0, 1, 2)


def test_the_metric_items_carry_the_chinese_name_and_the_band_key() -> None:
    """验证回归指标条目包含单位、分档键与数值。"""
    blocks = ran("regression_metrics", scored(straight(20))).report()
    items = {item["key"]: item for item in items_of(blocks, "回归指标")}
    assert items["r2"]["score_kind"] == "r2"
    assert items["mape"]["unit"] == "%"
    assert items["rmse"]["score_kind"] == ""
    assert items["mae"]["value"] == pytest.approx(1.0)


def test_the_residual_mean_and_spread_ride_along_with_the_metrics() -> None:
    """验证评估指标负载包含残差均值与残差标准差。"""
    frame = scored(straight(20))
    payload = ran("regression_metrics", frame).run({"scored": frame})["metrics"]
    assert isinstance(payload, MetricsPayload)
    assert payload.metrics["residual_mean"] == pytest.approx(1.0)
    assert payload.metrics["residual_std"] == pytest.approx(0.0)


def test_the_residual_bins_carry_the_zero_line_and_the_bias_line() -> None:
    """验证零方差残差分布仅包含零误差与偏均值参考线。"""
    blocks = ran("regression_metrics", scored(straight(20))).report()
    column = block_of(blocks, "残差分布").payload["by_column"][0]
    assert [mark["label"] for mark in column["marks"]] == ["零误差", "偏均值"]
    assert column["marks"][1]["at"] == pytest.approx(1.0)


def test_the_quantiles_come_from_the_interpolation_we_wrote_down() -> None:
    """验证残差分位数与最大绝对误差计算结果。"""
    rows = tuple((float(seat), 0.0) for seat in range(11))
    items = items_of(
        ran("regression_metrics", scored(rows)).report(), "残差分位数"
    )
    found = {item["name"]: item["value"] for item in items}
    assert found["中位数"] == pytest.approx(5.0)
    assert found["下四分位"] == pytest.approx(2.5)
    assert found["最大绝对误差"] == pytest.approx(10.0)


def test_the_worst_rows_come_first_and_carry_their_moment() -> None:
    """验证最大误差行按误差降序排列并保留时刻信息。"""
    rows = ((1.0, 1.0), (2.0, 2.0), (3.0, 30.0), (4.0, 4.5))
    items = items_of(
        ran("regression_metrics", scored(rows, has_index=True)).report(),
        "误差最大的那几行",
    )
    assert items[0]["value"] == pytest.approx(-27.0)
    assert items[0]["row"] == 2
    assert items[0]["name"] == "1970-01-01T02:00:00+00:00"
    assert items[1]["value"] == pytest.approx(-0.5)


def test_a_scored_frame_without_moments_falls_back_to_row_numbers() -> None:
    """验证无时间索引时最大误差行使用行号标识。"""
    items = items_of(
        ran("regression_metrics", scored(((1.0, 5.0), (2.0, 2.0)))).report(),
        "误差最大的那几行",
    )
    assert items[0]["name"] == "第 1 行"


def test_the_scored_worst_load_still_fits_the_report_budget() -> None:
    """验证回归评估在最大数据量、散点数与分桶数下仍满足报告体积预算。"""
    frame = scored(straight(YEAR_ROWS), has_index=True)
    operator = ran(
        "regression_metrics",
        frame,
        max_scatter_points=MAX_SCATTER,
        residual_bins=MAX_BINS,
    )
    report = report_budget.fit_report(operator.report())
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES


def classified() -> Frame:
    """构造包含三个类别五行的分类打分帧。"""
    return scored(((0.0, 0.0), (0.0, 1.0), (1.0, 1.0), (1.0, 1.0), (2.0, 2.0)))


def test_a_multiclass_report_lays_out_only_three_blocks() -> None:
    """验证多分类评估报告仅包含口径、指标与类别分布三块。"""
    blocks = ran("classification_metrics", classified()).report()
    assert [(block.kind, block.zone, block.title) for block in blocks] == [
        ("rows", "step", "评估口径"),
        ("breakdown", "stats", "分类指标"),
        ("breakdown", "charts", "类别分布"),
    ]


def test_the_scope_counts_the_rows_it_got_right_and_wrong() -> None:
    """验证评估口径块统计测试行数、类目数及判对判错行数。"""
    stages = stages_of(
        ran("classification_metrics", classified()).report(), "评估口径"
    )
    assert stages["测试行数"]["value"] == 5
    assert stages["类目数"]["value"] == 3
    assert stages["判对"]["value"] == 4
    assert stages["判错"]["value"] == 1


def test_the_class_shares_put_the_truth_beside_the_prediction() -> None:
    """验证类别分布块同时展示真实占比与预测占比。"""
    items = items_of(
        ran("classification_metrics", classified()).report(), "类别分布"
    )
    found = {item["name"]: item for item in items}
    assert found["0"]["before"] == pytest.approx(0.4)
    assert found["0"]["after"] == pytest.approx(0.2)
    assert found["1"]["after"] == pytest.approx(0.6)
    assert found["1"]["predicted_rows"] == 3


def test_the_positive_class_is_named_in_the_text_the_labels_use() -> None:
    """验证正类数值配置被归一化为与标签一致的字符串。"""
    frame = classified()
    payload = ran("classification_metrics", frame, positive_label=1.0).run(
        {"scored": frame}
    )["metrics"]
    assert isinstance(payload, MetricsPayload)
    assert payload.positive_label_text == "1"
    assert payload.labels == ("0", "1", "2")


def test_a_positive_class_that_never_shows_up_says_so() -> None:
    """验证测试集中未出现正类时分类指标说明明确提示。"""
    blocks = ran(
        "classification_metrics", classified(), positive_label=7.0
    ).report()
    label = block_of(blocks, "分类指标").payload["label"]
    assert "「7」" in label
    assert "一次都没出现过" in label


def test_a_positive_class_that_shows_up_names_itself_instead() -> None:
    """验证测试集中存在正类时分类指标说明标示正类名称。"""
    blocks = ran(
        "classification_metrics", classified(), positive_label=2.0
    ).report()
    label = block_of(blocks, "分类指标").payload["label"]
    assert "正类「2」" in label
    assert "一次都没出现过" not in label


def test_an_empty_test_set_is_refused_instead_of_drawing_a_blank() -> None:
    """验证空测试集执行分类评估时抛出算子错误。"""
    with pytest.raises(OperatorError, match="一行都没有"):
        ran("classification_metrics", scored(()))


def test_the_classification_worst_load_still_fits_the_report_budget() -> None:
    """验证多分类评估在最大规模数据下仍满足报告体积预算。"""
    rows = tuple(
        (float(seat % 20), float((seat + 1) % 20)) for seat in range(YEAR_ROWS)
    )
    operator = ran("classification_metrics", scored(rows))
    report = report_budget.fit_report(operator.report())
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES
