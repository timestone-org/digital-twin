"""验证无拟合清洗算子（类型转换、缺失剔除、条件过滤）与空值语义。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    OperatorError,
    registry,
)

NUMBERS = "读数"  # 数值列名
LABEL = "标记"  # 标签列名


def _frame(
    rows: tuple[tuple[Any, ...], ...], *, dtype: str = "string"
) -> Frame:
    """构造两列清洗测试帧。Args: rows, dtype。"""
    return Frame(
        columns=(
            FrameColumn(key=NUMBERS, name=NUMBERS, dtype="number"),
            FrameColumn(key=LABEL, name=LABEL, dtype=dtype),
        ),
        rows=rows,
    )


def _run(code: str, frame: Frame, **config: Any) -> Frame:
    """运行指定清洗算子并返回输出帧。Args: code, frame, config。"""
    operator, _ = registry.build(code, config)
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    produced = operator.run({"frame": frame})["frame"]
    assert isinstance(produced, Frame)
    return produced


def test_casting_to_number_also_changes_the_column_type() -> None:
    """验证转换为数值类型后列定义类型同步更新。"""
    frame = _frame(((1.0, "12.5"), (2.0, "3")))
    got = _run("cast_type", frame, columns=[LABEL], to="number")
    assert got.column_of(LABEL).dtype == "number"
    assert got.values_of(LABEL) == [12.5, 3.0]


def test_a_value_that_will_not_cast_becomes_blank_not_zero() -> None:
    """验证无法转换的值转为 None 而非零。"""
    frame = _frame(((1.0, "十二"), (2.0, "3")))
    got = _run("cast_type", frame, columns=[LABEL], to="number")
    assert got.values_of(LABEL) == [None, 3.0]


def test_casting_can_be_asked_to_fail_loudly_instead() -> None:
    """验证 error 模式下遇到非法值抛出包含原值的错误。"""
    frame = _frame(((1.0, "十二"),))
    with pytest.raises(OperatorError, match="十二"):
        _run("cast_type", frame, columns=[LABEL], to="number", on_error="error")


def test_a_blank_stays_blank_through_a_cast() -> None:
    """验证原始空值在类型转换后仍保持为 None。"""
    frame = _frame(((1.0, None),))
    got = _run("cast_type", frame, columns=[LABEL], to="number")
    assert got.values_of(LABEL) == [None]


def test_dropping_rows_looks_only_at_the_listed_columns() -> None:
    """验证按行丢弃缺失值仅检查指定的列集合。"""
    frame = _frame(((1.0, None), (None, "甲"), (3.0, "乙")))
    got = _run("drop_missing", frame, axis="row", subset=[NUMBERS])
    assert got.values_of(NUMBERS) == [1.0, 3.0]


def test_dropping_rows_with_all_needs_every_listed_column_blank() -> None:
    """验证 all 模式仅在目标列全部为空时丢弃该行。"""
    frame = _frame(((1.0, None), (None, None), (3.0, "乙")))
    got = _run("drop_missing", frame, axis="row", how="all")
    assert got.row_count == 2


def test_dropping_every_row_is_an_error_not_an_empty_frame() -> None:
    """验证全部行被丢弃时抛出算子错误。"""
    frame = _frame(((None, None), (None, None)))
    with pytest.raises(OperatorError, match="每一行都被丢掉"):
        _run("drop_missing", frame, axis="row")


def test_dropping_columns_goes_by_the_null_ratio() -> None:
    """验证按列丢弃缺失值依据空值率阈值判断。"""
    frame = _frame(((1.0, None), (2.0, None), (3.0, "乙")))
    got = _run("drop_missing", frame, axis="col", max_null_ratio=0.5)
    assert got.keys == (NUMBERS,)


def test_dropping_columns_makes_the_column_set_unknowable() -> None:
    """验证按列丢弃模式下输出列集静态声明为未知。"""
    operator = registry.get("drop_missing")
    given = {"frame": (NUMBERS, LABEL)}
    by_row = operator.describe_columns(
        operator.CONFIG_MODEL.model_validate({"axis": "row"}), given
    )
    by_col = operator.describe_columns(
        operator.CONFIG_MODEL.model_validate({"axis": "col"}), given
    )
    assert by_row["frame"] == (NUMBERS, LABEL)
    assert by_col["frame"] is None


def test_filtering_keeps_the_rows_that_pass() -> None:
    """验证数值比较过滤保留满足条件的行。"""
    frame = _frame(((1.0, "甲"), (5.0, "乙"), (9.0, "丙")))
    got = _run("filter_rows", frame, column=NUMBERS, op="gte", value=5.0)
    assert got.values_of(NUMBERS) == [5.0, 9.0]


def test_a_blank_never_passes_a_comparison() -> None:
    """验证空值不通过任何数值比较条件。"""
    frame = _frame(((None, "甲"), (5.0, "乙")))
    got = _run("filter_rows", frame, column=NUMBERS, op="lte", value=100.0)
    assert got.values_of(NUMBERS) == [5.0]


def test_filtering_on_blankness_works_on_any_column() -> None:
    """验证空值判断过滤支持非数值列。"""
    frame = _frame(((1.0, None), (2.0, "乙")))
    got = _run("filter_rows", frame, column=LABEL, op="not_blank")
    assert got.values_of(LABEL) == ["乙"]


def test_filtering_everything_away_is_an_error() -> None:
    """验证过滤结果为空帧时抛出包含列名的错误。"""
    frame = _frame(((1.0, "甲"),))
    with pytest.raises(OperatorError, match=NUMBERS):
        _run("filter_rows", frame, column=NUMBERS, op="gt", value=100.0)


def test_comparing_a_text_column_is_refused() -> None:
    """验证对文本列执行数值比较过滤被拒绝。"""
    frame = _frame(((1.0, "甲"),))
    with pytest.raises(OperatorError, match="数值列"):
        _run("filter_rows", frame, column=LABEL, op="gte", value=1.0)
