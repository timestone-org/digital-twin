"""标准化与独热编码报告的逐列尺度、分布参考线、类目命中与类目账测试。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    CellValue,
    Frame,
    FrameColumn,
    registry,
)
from platform_server.apps.modeling.operators.featureblocks import (
    MEAN_NOTE,
    MISS_NOTE,
    SKIPPED_SCALE_REASON,
    UNIT_NOTE,
)
from platform_server.apps.modeling.operators.fitting import (
    PLAN_METHOD,
    PLAN_RANDOM_STATE,
    PLAN_TARGET,
    PLAN_TEST_RATIO,
)
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES
from unit.modeling_fakes import hints_of

KEY = "温度"  # 主数值测试列名
OTHER = "负荷"  # 辅助数值测试列名
TEXT_KEY = "色"  # 文本类别测试列名
WIDE_COLUMNS = 60  # 压测宽帧列数
YEAR_ROWS = 366 * 24  # 闰年逐时压测行数
MAX_CATEGORIES = 20  # 单列类目数量上限
ROOT_TWO = 2**0.5  # [1..5] 样本总体标准差
ROOT_FIVE = 5**0.5  # [0,2,4,6] 样本总体标准差


def frame_of(
    columns: dict[str, list[float | None]],
    *,
    units: dict[str, str] | None = None,
) -> Frame:
    """按列字典构造数值帧。Args: columns, units（按列名映射单位）。"""
    keys = list(columns)
    height = len(columns[keys[0]])
    worn = units or {}
    rows: tuple[tuple[CellValue, ...], ...] = tuple(
        tuple(columns[key][index] for key in keys) for index in range(height)
    )
    return Frame(
        columns=tuple(
            FrameColumn(
                key=key, name=key, dtype="number", unit=worn.get(key, "")
            )
            for key in keys
        ),
        rows=rows,
    )


def text_frame(columns: dict[str, list[str | None]]) -> Frame:
    """按列字典构造文本帧。Args: columns。"""
    keys = list(columns)
    height = len(columns[keys[0]])
    rows: tuple[tuple[CellValue, ...], ...] = tuple(
        tuple(columns[key][index] for key in keys) for index in range(height)
    )
    return Frame(
        columns=tuple(
            FrameColumn(key=key, name=key, dtype="string") for key in keys
        ),
        rows=rows,
    )


def half_split(target: str = OTHER) -> dict[str, Any]:
    """构造按时序对半切分的计划字典。Args: target。"""
    return {
        PLAN_TARGET: target,
        PLAN_METHOD: "time_order",
        PLAN_TEST_RATIO: 0.5,
        PLAN_RANDOM_STATE: 0,
    }


def run_of(
    code: str,
    frame: Frame,
    *,
    plan: dict[str, Any] | None = None,
    **config: Any,
) -> tuple[Frame, dict[str, ReportBlock]]:
    """运行指定算子并返回输出帧及报告块映射。

    Args: code, frame, plan, config。
    """
    operator, _ = registry.build(code, config)
    operator.bind_runtime(tz_offset_minutes=480, split_plan=plan)
    produced = operator.run({"frame": frame})["frame"]
    assert isinstance(produced, Frame)
    return produced, {block.kind: block for block in operator.report()}


def blocks_of(
    code: str,
    frame: Frame,
    *,
    plan: dict[str, Any] | None = None,
    **config: Any,
) -> dict[str, ReportBlock]:
    """运行指定算子并返回按类型索引的报告块。

    Args: code, frame, plan, config。
    """
    return run_of(code, frame, plan=plan, **config)[1]


def params_of(blocks: dict[str, ReportBlock], key: str) -> dict[str, Any]:
    """提取指定列在拟合表中的参数字典。Args: blocks, key。"""
    rows: list[dict[str, Any]] = blocks["fits"].payload["by_column"]
    return next(row["params"] for row in rows if row["key"] == key)


def reason_of(blocks: dict[str, ReportBlock], key: str) -> str:
    """提取指定列在拟合表中的跳过原因。Args: blocks, key。"""
    rows: list[dict[str, Any]] = blocks["fits"].payload["by_column"]
    return next(row["skipped_reason"] for row in rows if row["key"] == key)


def items_of(blocks: dict[str, ReportBlock]) -> list[dict[str, Any]]:
    """返回明细报告块中的条目列表。Args: blocks。"""
    listed: list[dict[str, Any]] = blocks["breakdown"].payload["items"]
    return listed


def item_of(blocks: dict[str, ReportBlock], name: str) -> dict[str, Any]:
    """按名称提取明细报告块中的条目。Args: blocks, name。"""
    return next(item for item in items_of(blocks) if item["name"] == name)


def marks_of(blocks: dict[str, ReportBlock], key: str) -> list[dict[str, Any]]:
    """返回分布图中指定列的参考线列表。Args: blocks, key。"""
    listed: list[dict[str, Any]] = blocks["bins"].payload["by_column"]
    found = next(column for column in listed if column["key"] == key)
    marks: list[dict[str, Any]] = found["marks"]
    return marks


def wide_numbers() -> Frame:
    """构造 60 列与闰年逐时行数的宽数值测试帧。"""
    return frame_of(
        {
            f"很长的列名字第{index}列": [
                (
                    None
                    if (row + index) % 41 == 0
                    else float((row % 97) * (index + 1)) + 0.123456789
                )
                for row in range(YEAR_ROWS)
            ]
            for index in range(WIDE_COLUMNS)
        }
    )


def wide_categories(columns: int, categories: int) -> Frame:
    """构造指定列数与类目数的宽文本测试帧。Args: columns, categories。"""
    return text_frame(
        {
            f"类目列第{index}列": [
                f"名字长一点的类目第{(row + index) % categories}个"
                for row in range(YEAR_ROWS)
            ]
            for index in range(columns)
        }
    )


def test_a_standardize_that_never_ran_says_nothing() -> None:
    """验证未执行的标准化算子返回空报告。"""
    operator, _ = registry.build("standardize", {})
    assert operator.report() == ()


def test_the_scale_table_carries_the_center_and_the_span() -> None:
    """验证标准化拟合表记录中心、尺度、拟合行数及缩放前后统计量。"""
    blocks = blocks_of(
        "standardize", frame_of({KEY: [1.0, 2.0, 3.0, 4.0, 5.0, None]})
    )
    params = params_of(blocks, KEY)
    assert params["center"] == 3.0
    assert params["scale"] == pytest.approx(ROOT_TWO)
    assert params["fit_rows"] == 5
    assert blocks["fits"].payload["total_rows"] == 6
    assert params["before_min"] == 1.0
    assert params["before_p50"] == 3.0
    assert params["before_max"] == 5.0
    assert params["after_min"] == pytest.approx(-2.0 / ROOT_TWO)
    assert params["after_mean"] == pytest.approx(0.0)
    assert blocks["fits"].payload["method"] == "zscore"


def test_the_scale_comes_from_the_training_rows_only() -> None:
    """验证标准化参数仅由训练行拟合得出。"""
    values = [0.0, 2.0, 4.0, 6.0, 100.0, 100.0, 100.0, 100.0]
    blocks = blocks_of(
        "standardize",
        frame_of({KEY: values, OTHER: [1.0] * 8}),
        plan=half_split(),
        columns=[KEY],
    )
    params = params_of(blocks, KEY)
    assert params["center"] == 3.0
    assert params["scale"] == pytest.approx(ROOT_FIVE)
    assert params["fit_rows"] == 4
    assert params["before_mean"] == 51.5
    assert params["after_mean"] == pytest.approx((51.5 - 3.0) / ROOT_FIVE)
    assert blocks["fits"].payload["train_rows"] == 4
    assert blocks["fits"].payload["total_rows"] == 8


def test_the_step_block_says_the_mean_will_not_be_zero() -> None:
    """验证步骤说明包含均值口径提示。"""
    blocks = blocks_of("standardize", frame_of({KEY: [1.0, 2.0, 3.0]}))
    assert MEAN_NOTE in hints_of(blocks["cells"])


def test_a_standardized_column_drops_the_unit_it_used_to_wear() -> None:
    """验证标准化后的列清除单位且未处理列保留原单位。"""
    frame = frame_of(
        {KEY: [1.0, 2.0, 3.0], OTHER: [4.0, 5.0, 6.0]},
        units={KEY: "℃", OTHER: "kW"},
    )
    produced, _ = run_of("standardize", frame, columns=[KEY])
    assert produced.column_of(KEY).unit == ""
    assert produced.column_of(OTHER).unit == "kW"
    assert frame.column_of(KEY).unit == "℃"


def test_the_unit_note_shows_up_when_any_scaled_column_wore_one() -> None:
    """验证任一缩放列带有单位时输出单位清除提示。"""
    frame = frame_of(
        {KEY: [1.0, 2.0, 3.0], OTHER: [4.0, 5.0, 6.0]}, units={KEY: "℃"}
    )
    blocks = blocks_of("standardize", frame)
    assert UNIT_NOTE in hints_of(blocks["cells"])


def test_the_unit_note_stays_away_when_no_column_wore_one() -> None:
    """验证缩放列均无单位时不输出单位清除提示。"""
    blocks = blocks_of("standardize", frame_of({KEY: [1.0, 2.0, 3.0]}))
    assert hints_of(blocks["cells"]) == [MEAN_NOTE]


def test_the_cells_block_counts_the_numbers_it_replaced() -> None:
    """验证单元格变更块按替换数降序记录各列变更与示例值。"""
    blocks = blocks_of(
        "standardize",
        frame_of(
            {
                KEY: [1.0, 2.0, None, 4.0, 8.0],
                OTHER: [1.0, 2.0, 3.0, 4.0, 5.0],
            }
        ),
    )
    changed: list[dict[str, Any]] = blocks["cells"].payload["by_column"]
    assert [row["key"] for row in changed] == [OTHER, KEY]
    assert [row["changed"] for row in changed] == [5, 4]
    assert changed[1]["samples"] == [1.0, 2.0, 4.0]


def test_a_column_that_is_not_a_number_reports_no_points_at_all() -> None:
    """验证全 NaN 列的缩放前分位统计均为空值。"""
    blocks = blocks_of(
        "standardize", frame_of({KEY: [float("nan"), float("nan")]})
    )
    params = params_of(blocks, KEY)
    assert params["before_min"] is None
    assert params["before_p50"] is None
    assert params["before_mean"] is None
    assert params["before_max"] is None


def test_a_one_hot_with_no_columns_says_it_encoded_nothing() -> None:
    """验证未配置编码列的独热算子输出零列变更说明。"""
    blocks = blocks_of("one_hot", text_frame({TEXT_KEY: ["红", "蓝"]}))
    assert blocks["columns"].payload["added"] == []
    assert blocks["columns"].payload["reason"] == "0 列编成 0 个 0/1 列"
    assert items_of(blocks) == []


def test_a_skipped_constant_column_keeps_its_row_and_says_why() -> None:
    """验证跳过的常量列保留在拟合表中并记录跳过原因。"""
    frame = frame_of({KEY: [7.0, 7.0, 7.0], OTHER: [1.0, 2.0, 3.0]})
    blocks = blocks_of("standardize", frame, on_constant_column="skip")
    assert params_of(blocks, KEY)["center"] is None
    assert params_of(blocks, KEY)["scale"] is None
    assert params_of(blocks, KEY)["fit_rows"] == 3
    assert reason_of(blocks, KEY) == SKIPPED_SCALE_REASON
    assert reason_of(blocks, OTHER) == ""
    assert [row["key"] for row in blocks["cells"].payload["by_column"]] == [
        OTHER
    ]


def test_the_zscore_lines_stand_one_sigma_apart() -> None:
    """验证 zscore 分布参考线位于均值及正负一倍标准差处。"""
    blocks = blocks_of(
        "standardize", frame_of({KEY: [1.0, 2.0, 3.0, 4.0, 5.0]})
    )
    marks = marks_of(blocks, KEY)
    assert [mark["at"] for mark in marks] == pytest.approx(
        [3.0 - ROOT_TWO, 3.0, 3.0 + ROOT_TWO]
    )
    assert marks[1]["label"] == "z = 0（μ）"


def test_the_minmax_lines_stand_where_zero_and_one_land() -> None:
    """验证 minmax 分布参考线位于极值端点处。"""
    blocks = blocks_of(
        "standardize",
        frame_of({KEY: [10.0, 20.0, 30.0, 40.0]}),
        method="minmax",
    )
    marks = marks_of(blocks, KEY)
    assert [mark["at"] for mark in marks] == [10.0, 40.0]
    assert [mark["label"] for mark in marks] == ["压到 0", "压到 1"]


def test_the_widest_column_leads_the_distribution_charts() -> None:
    """验证分布图列按跨度降序排列。"""
    blocks = blocks_of(
        "standardize",
        frame_of(
            {
                "A 窄": [1.0, 2.0, 3.0],
                "Z 宽": [0.0, 500.0, 1000.0],
            }
        ),
    )
    listed: list[dict[str, Any]] = blocks["bins"].payload["by_column"]
    assert [column["key"] for column in listed] == ["Z 宽", "A 窄"]


def test_the_distribution_chart_is_the_main_picture() -> None:
    """验证分布图块被标记为主体图。"""
    blocks = blocks_of("standardize", frame_of({KEY: [1.0, 2.0, 3.0]}))
    assert blocks["bins"].payload["is_primary"] is True
    assert "is_primary" not in blocks["fits"].payload


def test_the_worst_standardize_load_still_fits_the_report_budget() -> None:
    """验证最大规模数值帧的标准化报告仍满足体积预算。"""
    operator, _ = registry.build("standardize", {})
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"frame": wide_numbers()})
    report = report_budget.fit_report(operator.report())
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES


def test_the_worst_standardize_load_keeps_the_tables_within_their_caps() -> (
    None
):
    """验证标准化报告各区块条目数不超过上限。"""
    blocks = blocks_of("standardize", wide_numbers())
    assert len(blocks["fits"].payload["by_column"]) == WIDE_COLUMNS
    assert len(blocks["bins"].payload["by_column"]) == 8
    assert len(blocks["cells"].payload["by_column"]) == 12


def test_a_one_hot_that_never_ran_says_nothing() -> None:
    """验证未执行的独热算子返回空报告。"""
    operator, _ = registry.build("one_hot", {})
    assert operator.report() == ()


def test_the_category_hits_are_counted_on_the_whole_frame() -> None:
    """验证独热类目在训练段确定并在整帧统计命中数。"""
    frame = text_frame(
        {TEXT_KEY: ["红", "红", "蓝", "蓝", "红", "绿", "绿", None]}
    )
    blocks = blocks_of(
        "one_hot",
        frame,
        plan=half_split(),
        columns=[TEXT_KEY],
    )
    red = item_of(blocks, f"{TEXT_KEY}=红")
    assert red["value"] == 3
    assert red["fit_count"] == 2
    assert red["kept"] is True
    assert red["position"] == 0
    assert red["ratio"] == 0.375


def test_the_two_kinds_of_miss_are_reported_apart() -> None:
    """验证独热报告区分未见过类目与空值两类未命中行数。"""
    frame = text_frame(
        {TEXT_KEY: ["红", "红", "蓝", "蓝", "红", "绿", "绿", None]}
    )
    blocks = blocks_of("one_hot", frame, plan=half_split(), columns=[TEXT_KEY])
    params = params_of(blocks, TEXT_KEY)
    assert params["hit_rows"] == 5
    assert params["unseen_rows"] == 2
    assert params["blank_rows"] == 1
    assert params["unseen_ratio"] == 0.25
    assert params["blank_ratio"] == 0.125
    assert MISS_NOTE in hints_of(blocks["fits"])


def test_the_cut_categories_stay_in_the_ranking_marked_as_dropped() -> None:
    """验证被截断的类目保留在排行中并标记为未保留。"""
    frame = text_frame({TEXT_KEY: ["红"] * 3 + ["蓝"] * 2 + ["绿"]})
    blocks = blocks_of(
        "one_hot",
        frame,
        columns=[TEXT_KEY],
        max_categories=2,
        on_many_categories="keep_top",
    )
    assert [item["name"] for item in items_of(blocks)] == [
        f"{TEXT_KEY}=红",
        f"{TEXT_KEY}=蓝",
        f"{TEXT_KEY}=绿",
    ]
    green = item_of(blocks, f"{TEXT_KEY}=绿")
    assert green["kept"] is False
    assert green["position"] is None
    assert green["fit_count"] == 1
    params = params_of(blocks, TEXT_KEY)
    assert params["categories"] == 3
    assert params["kept"] == 2
    assert params["cut"] == 1
    assert params["unseen_rows"] == 1


def test_the_column_diff_names_what_got_encoded() -> None:
    """验证独热列变更报告与输出帧列名一致。"""
    frame = text_frame({TEXT_KEY: ["红", "红", "蓝"]})
    produced, blocks = run_of("one_hot", frame, columns=[TEXT_KEY])
    change = blocks["columns"].payload
    assert change["added"] == [f"{TEXT_KEY}=红", f"{TEXT_KEY}=蓝"]
    assert change["removed"] == [TEXT_KEY]
    assert change["kept"] == 2
    assert list(produced.keys) == change["added"]


def test_the_worst_one_hot_load_still_fits_the_report_budget() -> None:
    """验证最大规模类目帧的独热报告仍满足体积预算。"""
    operator, _ = registry.build(
        "one_hot",
        {
            "columns": [f"类目列第{index}列" for index in range(3)],
            "max_categories": MAX_CATEGORIES,
        },
    )
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"frame": wide_categories(3, MAX_CATEGORIES)})
    report = report_budget.fit_report(operator.report())
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES


def test_the_one_hot_ranking_stops_at_sixty_items() -> None:
    """验证独热类目排行最多输出六十条且保留完整逐列账。"""
    blocks = blocks_of(
        "one_hot",
        wide_categories(4, MAX_CATEGORIES),
        columns=[f"类目列第{index}列" for index in range(4)],
        max_categories=MAX_CATEGORIES,
    )
    assert len(items_of(blocks)) == 60
    assert len(blocks["fits"].payload["by_column"]) == 4


def test_each_of_the_three_puts_something_in_the_first_zone() -> None:
    """验证标准化、特征选择与独热算子均生成步骤区报告块。"""
    numbers = frame_of({KEY: [1.0, 2.0, 3.0], OTHER: [4.0, 5.0, 7.0]})
    zones = {
        "standardize": blocks_of("standardize", numbers),
        "select_feature": blocks_of("select_feature", numbers, top_k=1),
        "one_hot": blocks_of(
            "one_hot",
            text_frame({TEXT_KEY: ["红", "红", "蓝"]}),
            columns=[TEXT_KEY],
        ),
    }
    for blocks in zones.values():
        assert "step" in {block.zone for block in blocks.values()}


def test_a_replayed_standardize_reports_nothing() -> None:
    """验证回放已拟合参数的标准化算子不输出报告。"""
    frame = frame_of({KEY: [1.0, 2.0, 3.0]})
    operator, _ = registry.build("standardize", {})
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"frame": frame})
    replayed, _ = registry.build("standardize", {})
    replayed.bind_runtime(tz_offset_minutes=480, split_plan=None)
    replayed.load_fitted(operator.dump_fitted() or {})
    replayed.run({"frame": frame})
    assert operator.report() != ()
    assert replayed.report() == ()
