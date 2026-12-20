"""验证三个清洗算子报告中的转换失败明细、丢行归因与分布契约。

参见规格 §11 R-14。
"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    CellValue,
    Frame,
    FrameColumn,
    ReportBlock,
    registry,
)
from platform_server.apps.modeling.operators.cleaning_report import (
    NOTE_BLANK_COMPARED,
    NOTE_BLANK_JUDGED,
    NOTE_CAST_NO_BLANK,
    NOTE_HOLED_ALL,
    NOTE_HOLED_ANY,
    NOTE_NO_BLANK,
    OFF_AXIS_BLANK,
)
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES

FIRST = "露点"  # 第一测试列名
SECOND = "湿度"  # 第二测试列名
WIDE_COLUMNS = 60  # 宽帧测试列数
WIDE_ROWS = 20_000  # 宽帧测试行数


def framed(
    rows: tuple[tuple[CellValue, ...], ...], *, dtype: str = "string"
) -> Frame:
    """构造两列清洗报告测试帧。Args: rows, dtype。"""
    return Frame(
        columns=(
            FrameColumn(key=FIRST, name=FIRST, dtype="number"),
            FrameColumn(key=SECOND, name=SECOND, dtype=dtype),
        ),
        rows=rows,
    )


def wide(*, dtype: str, cell: CellValue, rows: int) -> Frame:
    """构造 60 列宽帧测试数据。Args: dtype, cell, rows。"""
    keys = tuple(
        f"很长的台账列名字第{index}列" for index in range(WIDE_COLUMNS)
    )
    return Frame(
        columns=tuple(
            FrameColumn(key=key, name=key, dtype=dtype, unit="℃")
            for key in keys
        ),
        rows=tuple(tuple(cell for _ in keys) for _ in range(rows)),
    )


def blocks_of(code: str, frame: Frame, **config: Any) -> dict[str, ReportBlock]:
    """运行算子并返回按块种类索引的报告字典。Args: code, frame, config。"""
    return {block.kind: block for block in report_of(code, frame, **config)}


def report_of(
    code: str, frame: Frame, **config: Any
) -> tuple[ReportBlock, ...]:
    """运行算子并返回其报告块元组。Args: code, frame, config。"""
    operator, _ = registry.build(code, config)
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"frame": frame})
    return operator.report()


def stages_of(code: str, frame: Frame, **config: Any) -> dict[str, Any]:
    """提取漏斗图按阶段名称索引的字典。Args: code, frame, config。"""
    rows: list[dict[str, Any]] = blocks_of(code, frame, **config)[
        "rows"
    ].payload["funnel"]
    return {stage["name"]: stage for stage in rows}


def notes_of(block: ReportBlock) -> list[str]:
    """提取报告块中的说明文本列表。Args: block。"""
    listed: list[dict[str, Any]] = block.payload.get("notes") or []
    return [one["text"] for one in listed]


def spotless() -> Frame:
    """构造不含空值的两列测试帧。"""
    return framed(((1.0, "1"), (2.0, "2"), (3.0, "3")))


def fitted_size(code: str, frame: Frame, **config: Any) -> int:
    """计算报告经预算裁剪且无丢块后的字节数。Args: code, frame, config。"""
    report = report_budget.fit_report(report_of(code, frame, **config))
    assert report is not None
    assert report["dropped"] == []
    return report_budget.size_of(report)


def test_the_cells_that_would_not_convert_keep_their_original_values() -> None:
    """验证转换失败统计同时记录失败格数与原始示例值。"""
    frame = framed(
        ((1.0, "12.5"), (2.0, "--"), (3.0, None), (4.0, "n/a"), (5.0, "3"))
    )
    cells = blocks_of("cast_type", frame, columns=[SECOND], to="number")[
        "cells"
    ]
    assert cells.payload["by_column"] == [
        {
            "key": SECOND,
            "changed": 2,
            "low": None,
            "high": None,
            "samples": ["--", "n/a"],
        }
    ]


def test_a_column_that_converted_cleanly_is_left_out_of_the_broken_cells() -> (
    None
):
    """验证无转换失败的列不出现在失败明细列表中。"""
    frame = framed(((1.0, "12.5"), (2.0, "3")))
    cells = blocks_of("cast_type", frame, columns=[SECOND], to="number")[
        "cells"
    ]
    assert cells.payload["by_column"] == []


def test_the_broken_cells_put_the_worst_column_first() -> None:
    """验证转换失败列按失败数量降序排列。"""
    frame = Frame(
        columns=(
            FrameColumn(key=FIRST, name=FIRST, dtype="string"),
            FrameColumn(key=SECOND, name=SECOND, dtype="string"),
        ),
        rows=(("x", "1"), ("y", "2"), ("z", "w")),
    )
    cells = blocks_of("cast_type", frame, columns=[SECOND, FIRST], to="number")[
        "cells"
    ]
    ranked = [
        (item["key"], item["changed"]) for item in cells.payload["by_column"]
    ]
    assert ranked == [(FIRST, 3), (SECOND, 1)]


def test_the_null_ratio_bars_follow_the_same_worst_first_order() -> None:
    """验证空值率柱状图与转换失败列保持相同降序。"""
    frame = Frame(
        columns=(
            FrameColumn(key=FIRST, name=FIRST, dtype="string"),
            FrameColumn(key=SECOND, name=SECOND, dtype="string"),
        ),
        rows=(("x", "1"), ("y", "2"), ("z", "w")),
    )
    bins = blocks_of("cast_type", frame, columns=[SECOND, FIRST], to="number")[
        "bins"
    ]
    assert [
        (item["key"], item["bins"]) for item in bins.payload["by_column"]
    ] == [(FIRST, [0.0, 1.0]), (SECOND, [0.0, round(1 / 3, 6)])]


def test_the_dtype_pairs_only_list_the_columns_that_really_changed() -> None:
    """验证类型变更对照表仅包含实际发生变更的列。"""
    frame = framed(((1.0, "12.5"), (2.0, "3")))
    columns = blocks_of(
        "cast_type", frame, columns=[FIRST, SECOND], to="number"
    )["columns"]
    assert columns.payload["dtype_before"] == [
        {"key": SECOND, "before": "string", "after": "number"}
    ]
    assert columns.payload["kept"] == 2


def test_the_cast_reason_says_what_happens_to_the_cells_it_cannot_convert() -> (
    None
):
    """验证类型转换说明同时描述目标类型与异常值处理方式。"""
    frame = framed(((1.0, "12.5"),))
    columns = blocks_of(
        "cast_type", frame, columns=[SECOND], to="number", on_error="coerce"
    )["columns"]
    assert columns.payload["reason"] == "1 列转成数值，转不动的当成空值放过"


def test_the_null_ratio_is_paired_before_and_after_over_one_denominator() -> (
    None
):
    """验证转换前后空值率以同一总行数成对输出。"""
    frame = framed(((1.0, "1"), (2.0, "x"), (3.0, None), (4.0, "2")))
    bins = blocks_of("cast_type", frame, columns=[SECOND], to="number")["bins"]
    assert bins.payload["by_column"] == [
        {
            "key": SECOND,
            "bins": [0.25, 0.5],
            "labels": [],
            "dropped": [],
            "low": 0.0,
            "high": 1.0,
            "marks": [],
            "off_axis": None,
            "curve": None,
        }
    ]


def test_a_cast_with_no_blank_on_either_side_draws_no_bar_at_all() -> None:
    """验证转换前后均无空值时省略空值率图块并给出提示。"""
    made = blocks_of("cast_type", spotless(), columns=[SECOND], to="number")
    assert "bins" not in made
    assert notes_of(made["columns"]) == [
        NOTE_CAST_NO_BLANK.format(columns=1, rows=3)
    ]


def test_a_frame_with_no_rows_draws_no_null_ratio_bar_at_all() -> None:
    """验证零行输入时类型转换空值率柱列表为空。"""
    bins = blocks_of("cast_type", framed(()), columns=[SECOND], to="number")[
        "bins"
    ]
    assert bins.payload["by_column"][0]["bins"] == []


def test_casting_sixty_columns_of_junk_still_fits_the_report_budget() -> None:
    """验证宽帧全量转换失败报告仍满足字节预算。"""
    frame = wide(dtype="string", cell="--", rows=WIDE_ROWS)
    size = fitted_size(
        "cast_type", frame, columns=list(frame.keys), to="number"
    )
    assert size < REPORT_MAX_BYTES


def test_a_cast_that_never_ran_says_nothing() -> None:
    """验证未执行的 cast_type 算子返回空报告。"""
    operator, _ = registry.build("cast_type", {})
    assert operator.report() == ()


def holed() -> Frame:
    """构造含单列缺失与整行全空的两列测试帧。"""
    return framed(
        (
            (1.0, "a"),
            (None, "b"),
            (None, None),
            (1.0, None),
            (None, "c"),
        )
    )


def test_the_dropped_rows_are_blamed_on_the_columns_that_were_blank() -> None:
    """验证丢行归因按空值贡献列降序排列。"""
    rows = blocks_of("drop_missing", holed(), axis="row")["rows"]
    assert rows.payload["by_column"] == [
        {"key": FIRST, "count": 3, "ratio": 0.75},
        {"key": SECOND, "count": 2, "ratio": 0.5},
    ]


def test_a_row_blank_in_two_columns_is_blamed_on_both_of_them() -> None:
    """验证多列同时为空的行在各涉及列分别计次。"""
    rows = blocks_of("drop_missing", holed(), axis="row")["rows"]
    shares = [item["ratio"] for item in rows.payload["by_column"]]
    assert sum(shares) == 1.25


def test_the_rows_blank_in_every_watched_column_are_counted_apart() -> None:
    """验证全空行与局部缺值行分别统计。"""
    rows = blocks_of("drop_missing", holed(), axis="row")["rows"]
    assert (rows.payload["dropped"], rows.payload["dropped_blank"]) == (4, 1)
    assert rows.payload["ratio_actual"] == 0.2


def test_the_any_judge_and_the_all_judge_say_different_things() -> None:
    """验证 any 与 all 模式漏斗阶段各自输出对应说明。"""
    any_note = stages_of("drop_missing", holed(), axis="row", how="any")
    all_note = stages_of("drop_missing", holed(), axis="row", how="all")
    assert any_note["被判缺失"] == {
        "name": "被判缺失",
        "value": 4,
        "unit": "行",
        "note": NOTE_HOLED_ANY,
    }
    assert all_note["被判缺失"] == {
        "name": "被判缺失",
        "value": 1,
        "unit": "行",
        "note": NOTE_HOLED_ALL,
    }


def test_each_watched_column_gets_its_own_null_ratio_bar_worst_first() -> None:
    """验证检查列空值率柱按空值率降序排列。"""
    bins = blocks_of("drop_missing", holed(), axis="row")["bins"]
    assert [
        (item["key"], item["bins"]) for item in bins.payload["by_column"]
    ] == [(FIRST, [0.6]), (SECOND, [0.4])]


def test_only_the_subset_columns_are_watched() -> None:
    """验证配置 subset 后空值率报告仅覆盖指定列。"""
    bins = blocks_of("drop_missing", holed(), axis="row", subset=[SECOND])[
        "bins"
    ]
    assert [item["key"] for item in bins.payload["by_column"]] == [SECOND]


def test_dropping_holed_rows_out_of_a_wide_frame_fits_the_report_budget() -> (
    None
):
    """验证宽帧按行丢缺失报告仍满足字节预算。"""
    frame = wide(dtype="string", cell=None, rows=WIDE_ROWS)
    rows = tuple(
        tuple(
            None if index == seat % WIDE_COLUMNS else "x"
            for index in range(WIDE_COLUMNS)
        )
        for seat in range(WIDE_ROWS - 1)
    )
    kept = (tuple("x" for _ in range(WIDE_COLUMNS)),)
    frame = Frame(columns=frame.columns, rows=(*rows, *kept))
    assert fitted_size("drop_missing", frame, axis="row") < REPORT_MAX_BYTES


def leaky() -> Frame:
    """构造两列空值率不同的测试帧。"""
    return framed(((1.0, "a"), (None, None), (None, "b"), (None, "c")))


def test_the_columns_over_the_line_are_named_and_the_line_is_stated() -> None:
    """验证按列丢弃报告列出被移除列名与阈值说明。"""
    columns = blocks_of(
        "drop_missing", leaky(), axis="col", max_null_ratio=0.5
    )["columns"]
    assert columns.payload["removed"] == [FIRST]
    assert columns.payload["kept"] == 1
    assert columns.payload["reason"] == "空值率超过 0.5 的列被丢掉"


def test_the_emptiest_column_left_standing_sits_next_to_the_line() -> None:
    """验证配置阈值与保留列最高空值率并列输出。"""
    rows = blocks_of("drop_missing", leaky(), axis="col", max_null_ratio=0.5)[
        "rows"
    ]
    assert rows.payload["ratio_configured"] == 0.5
    assert rows.payload["ratio_actual"] == 0.25


def test_dropping_columns_leaves_the_row_count_alone() -> None:
    """验证按列丢弃不改变行数且漏斗按列计数。"""
    rows = blocks_of("drop_missing", leaky(), axis="col", max_null_ratio=0.5)[
        "rows"
    ]
    assert (rows.payload["before"], rows.payload["after"]) == (4, 4)
    assert rows.payload["dropped"] == 0
    stages = stages_of("drop_missing", leaky(), axis="col", max_null_ratio=0.5)
    assert [
        stages[name]["value"] for name in ("进来", "空值率超过阈值", "留下")
    ] == [
        2,
        1,
        1,
    ]
    assert stages["进来"]["unit"] == "列"


def test_every_column_gets_a_bar_against_the_threshold_line() -> None:
    """验证各列空值率柱均附带阈值参考线标记。"""
    bins = blocks_of("drop_missing", leaky(), axis="col", max_null_ratio=0.5)[
        "bins"
    ]
    assert [
        (item["key"], item["bins"], item["marks"])
        for item in bins.payload["by_column"]
    ] == [
        (FIRST, [0.75], [{"at": 0.5, "label": "阈值", "intent": "danger"}]),
        (SECOND, [0.25], [{"at": 0.5, "label": "阈值", "intent": "danger"}]),
    ]


@pytest.mark.parametrize("axis", ["row", "col"])
def test_a_frame_without_a_blank_draws_no_null_ratio_bar(axis: str) -> None:
    """验证无空值输入时丢弃算子省略空值率图块并提示。Args: axis。"""
    made = blocks_of("drop_missing", spotless(), axis=axis)
    assert "bins" not in made
    assert notes_of(made["rows"]) == [NOTE_NO_BLANK.format(columns=2, rows=3)]


def test_a_frame_with_no_rows_still_draws_the_bar_it_cannot_compute() -> None:
    """验证零行输入时按列丢弃仍输出空柱图块且不报无空值提示。"""
    made = blocks_of("drop_missing", framed(()), axis="col")
    assert made["bins"].payload["by_column"][0]["bins"] == []
    assert notes_of(made["rows"]) == []


def test_dropping_empty_columns_out_of_a_wide_frame_fits_the_budget() -> None:
    """验证宽帧按列丢弃报告仍满足字节预算。"""
    frame = wide(dtype="string", cell=None, rows=WIDE_ROWS)
    rows = tuple(
        tuple(None if index % 2 == 0 else "x" for index in range(WIDE_COLUMNS))
        for _ in range(WIDE_ROWS)
    )
    frame = Frame(columns=frame.columns, rows=rows)
    size = fitted_size("drop_missing", frame, axis="col", max_null_ratio=0.5)
    assert size < REPORT_MAX_BYTES


def gapped() -> Frame:
    """构造含间断空值的单列数值测试帧。"""
    return Frame(
        columns=(FrameColumn(key=FIRST, name=FIRST, dtype="number"),),
        rows=((1.0,), (None,), (5.0,), (None,), (9.0,)),
    )


def test_the_blank_rows_a_comparison_dropped_are_counted_by_the_backend() -> (
    None
):
    """验证比较过滤报告准确统计因空值丢弃的行数。"""
    rows = blocks_of(
        "filter_rows", gapped(), column=FIRST, op="gte", value=5.0
    )["rows"]
    assert rows.payload["dropped"] == 3
    assert rows.payload["dropped_blank"] == 2
    assert rows.payload["ratio_actual"] == 0.4


def test_the_is_blank_judge_drops_no_row_for_being_blank() -> None:
    """验证 is_blank 过滤模式下因空丢弃行数计为零。"""
    rows = blocks_of("filter_rows", gapped(), column=FIRST, op="is_blank")[
        "rows"
    ]
    assert rows.payload["dropped"] == 3
    assert rows.payload["dropped_blank"] == 0


def test_the_funnel_adds_up_to_the_rows_that_stayed() -> None:
    """验证过滤漏斗各级行数守恒且空值阶段说明正确。"""
    stages = stages_of(
        "filter_rows", gapped(), column=FIRST, op="gte", value=5.0
    )
    assert [
        stages[name]["value"] for name in ("进来", "空值", "不合条件", "留下")
    ] == [
        5,
        2,
        1,
        2,
    ]
    assert stages["空值"]["note"] == NOTE_BLANK_COMPARED


def test_the_blank_judge_says_blanks_have_their_own_fate() -> None:
    """验证空值判定模式下漏斗空值阶段使用对应说明。"""
    stages = stages_of("filter_rows", gapped(), column=FIRST, op="not_blank")
    assert stages["空值"]["note"] == NOTE_BLANK_JUDGED


def test_the_blank_rows_stand_on_their_own_bar_off_the_axis() -> None:
    """验证直方图中空值行数作为独立离轴项统计。"""
    bins = blocks_of(
        "filter_rows", gapped(), column=FIRST, op="gte", value=5.0
    )["bins"]
    column = bins.payload["by_column"][0]
    assert column["off_axis"] == {"label": OFF_AXIS_BLANK, "count": 2}
    assert sum(column["bins"]) == 3.0
    assert (column["low"], column["high"]) == (1.0, 9.0)


def test_the_rows_a_filter_cut_are_shaded_bucket_by_bucket() -> None:
    """验证直方图逐桶准确标记被过滤条件剔除的行数。"""
    column = blocks_of(
        "filter_rows", gapped(), column=FIRST, op="gte", value=5.0
    )["bins"].payload["by_column"][0]
    assert sum(column["bins"]) == 3.0
    assert sum(column["dropped"]) == 1.0
    assert column["dropped"][0] == 1.0
    assert column["dropped"][-1] == 0.0


def test_a_judge_that_keeps_only_blanks_shades_every_bucket_on_the_axis() -> (
    None
):
    """验证仅保留空值时数轴上全部桶均计入丢弃段。"""
    column = blocks_of("filter_rows", gapped(), column=FIRST, op="is_blank")[
        "bins"
    ].payload["by_column"][0]
    assert sum(column["dropped"]) == 3.0
    assert column["dropped"][0] == 1.0
    assert column["dropped"][-1] == 1.0


def test_the_threshold_gets_a_line_on_the_histogram() -> None:
    """验证比较过滤在直方图标记阈值线而空值判定不标记。"""
    compared = blocks_of(
        "filter_rows", gapped(), column=FIRST, op="gte", value=5.0
    )["bins"]
    judged = blocks_of("filter_rows", gapped(), column=FIRST, op="not_blank")[
        "bins"
    ]
    assert compared.payload["by_column"][0]["marks"] == [
        {"at": 5.0, "label": "阈值", "intent": "danger"}
    ]
    assert judged.payload["by_column"][0]["marks"] == []


def test_a_non_numeric_judge_column_gets_no_histogram_at_all() -> None:
    """验证非数值过滤列不输出直方图分布块。"""
    frame = framed(((1.0, "a"), (2.0, None)))
    kinds = [
        block.kind
        for block in report_of(
            "filter_rows", frame, column=SECOND, op="not_blank"
        )
    ]
    assert kinds == ["rows"]


def test_filtering_a_wide_frame_still_fits_the_report_budget() -> None:
    """验证宽帧条件过滤报告仍满足字节预算。"""
    frame = wide(dtype="number", cell=1.0, rows=WIDE_ROWS)
    rows = tuple(
        tuple(float(seat % 997) for _ in range(WIDE_COLUMNS))
        for seat in range(WIDE_ROWS)
    )
    frame = Frame(columns=frame.columns, rows=rows)
    size = fitted_size(
        "filter_rows", frame, column=frame.keys[0], op="gte", value=1.0
    )
    assert size < REPORT_MAX_BYTES


def test_a_filter_that_never_ran_says_nothing() -> None:
    """验证未执行的 filter_rows 算子返回空报告。"""
    operator, _ = registry.build("filter_rows", {"column": FIRST})
    assert operator.report() == ()


def test_a_drop_that_never_ran_says_nothing() -> None:
    """验证未执行的 drop_missing 算子返回空报告。"""
    operator, _ = registry.build("drop_missing", {})
    assert operator.report() == ()


def test_every_cleaning_operator_says_something_in_the_first_zone() -> None:
    """验证所有清洗算子均在 step 区至少产出一个报告块。"""
    made = (
        report_of("cast_type", framed(((1.0, "1"),)), columns=[SECOND]),
        report_of("drop_missing", holed(), axis="row"),
        report_of("drop_missing", leaky(), axis="col"),
        report_of("filter_rows", gapped(), column=FIRST, op="not_blank"),
    )
    assert all(any(block.zone == "step" for block in blocks) for blocks in made)
