"""验证多台账对齐的就近匹配契约、复用统计与报告预算。"""

from typing import Any

from platform_server.apps.modeling.operators import (
    CellValue,
    Frame,
    FrameColumn,
    registry,
)
from platform_server.apps.modeling.operators.join import _matches
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES

SECOND = 1000  # 每秒对应的毫秒数
WIDE_COLUMNS = 60  # 宽表压测右侧列数
WIDE_ROWS = 5_000  # 宽表压测单侧行数
BIG_ROWS = 20_000  # 大规模匹配测试行数


def scan_nearest(
    left: tuple[int, ...], right: tuple[int, ...], tolerance: int
) -> list[int | None]:
    """按逐行全扫定义计算容差内最近的右侧行索引。

    Args: left, right, tolerance。
    """
    found: list[int | None] = []
    for moment in left:
        best: int | None = None
        best_gap = tolerance + 1
        for position, other in enumerate(right):
            gap = abs(other - moment)
            if gap < best_gap:
                best, best_gap = position, gap
        found.append(best)
    return found


def sided(key: str, moments: list[int]) -> Frame:
    """一列数值 + 时间索引。

    Args: key, moments。
    """
    return Frame(
        columns=(FrameColumn(key=key, name=key, dtype="number"),),
        rows=tuple((float(moment),) for moment in moments),
        index=tuple(moments),
    )


def report_of(
    left: Frame, right: Frame, **config: Any
) -> dict[str, ReportBlock]:
    """跑一遍对齐并把讲解按块种类归好。

    Args: left, right, config。
    """
    operator, _ = registry.build(
        "ledger_join", {"right_prefix": "右_", **config}
    )
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"left": left, "right": right})
    return {block.kind: block for block in operator.report()}


def stages_of(left: Frame, right: Frame, **config: Any) -> dict[str, Any]:
    """三分账按级名建键。

    Args: left, right, config。
    """
    rows = report_of(left, right, **config)["rows"]
    stages: list[dict[str, Any]] = rows.payload["funnel"]
    return {stage["name"]: stage for stage in stages}


def test_the_two_pointer_walk_matches_what_the_full_scan_answered() -> None:
    """验证就近匹配在等距平手时优先选取行号较小的右侧行。"""
    left = (0, 5, 10)
    right = (10, 0, 0)
    assert [found.position for found in _matches(left, right, 5)] == [1, 0, 0]
    assert scan_nearest(left, right, 5) == [1, 0, 0]


def test_the_two_pointer_walk_agrees_with_the_full_scan_on_messy_input() -> (
    None
):
    """验证就近匹配在乱序、重复与等距场景下与定义一致。"""
    right = tuple(
        ((index * 37) % 200) * SECOND for index in range(200)
    ) + tuple(((index * 13) % 50) * SECOND for index in range(50))
    left = tuple(
        step * SECOND + (0, SECOND // 2, -3 * SECOND)[step % 3]
        for step in range(300)
    )
    tolerance = 2 * SECOND
    got = [found.position for found in _matches(left, right, tolerance)]
    assert got == scan_nearest(left, right, tolerance)


def test_the_gap_it_kept_is_the_real_distance_to_that_row() -> None:
    """验证匹配结果保留的时刻差等于两行实际毫秒间距。"""
    left = (0, 3 * SECOND)
    right = (SECOND, 10 * SECOND)
    found = _matches(left, right, 5 * SECOND)
    assert [(item.position, item.gap) for item in found] == [
        (0, SECOND),
        (0, 2 * SECOND),
    ]


def test_a_row_beyond_the_tolerance_keeps_neither_row_nor_gap() -> None:
    """验证超出容差的行既不记录匹配索引也不记录时刻差。"""
    found = _matches((0,), (10 * SECOND,), SECOND)
    assert (found[0].position, found[0].gap) == (None, None)


def test_an_empty_right_side_matches_nothing() -> None:
    """验证右侧为空时所有左侧行均无匹配。"""
    assert [found.position for found in _matches((0, 1), (), SECOND)] == [
        None,
        None,
    ]


def test_twenty_thousand_rows_still_line_up_one_to_one() -> None:
    """验证两万行规模下两侧记录能够逐一正确对齐。"""
    left = tuple(index * SECOND for index in range(BIG_ROWS))
    right = tuple(index * SECOND + 10 for index in range(BIG_ROWS))
    found = _matches(left, right, 100)
    assert [item.position for item in found] == list(range(BIG_ROWS))
    assert {item.gap for item in found} == {10}


def test_the_tally_splits_the_rows_three_ways() -> None:
    """验证对齐报告将行数分别统计为匹配、仅左侧与未使用右侧。"""
    left = sided("温度", [0, SECOND])
    right = sided("湿度", [0, 999 * SECOND])
    stages = stages_of(left, right, tolerance_ms=500, how="left")
    assert stages["两边都有"]["value"] == 1
    assert stages["左有右无"]["value"] == 1
    assert stages["右侧从没被用上"]["value"] == 1
    assert stages["输出行数"]["value"] == 2


def test_dropping_the_lonely_rows_shows_up_as_a_shorter_output() -> None:
    """验证内连接丢弃的未匹配行体现在输出行数与保留率中。"""
    left = sided("温度", [0, SECOND])
    right = sided("湿度", [0, 999 * SECOND])
    block = report_of(left, right, tolerance_ms=500, how="inner")["rows"]
    assert block.payload["after"] == 1
    assert block.payload["dropped"] == 1
    assert block.payload["ratio_actual"] == 0.5


def test_the_prefixed_columns_are_named_one_by_one() -> None:
    """验证带前缀对齐报告逐项列出新增列并说明前缀。"""
    block = report_of(
        sided("温度", [0]), sided("湿度", [0]), tolerance_ms=SECOND
    )["columns"]
    assert block.payload["added"] == ["右_湿度"]
    assert block.payload["kept"] == 2
    assert "右_" in block.payload["reason"]


def test_without_a_prefix_the_columns_are_named_as_they_are() -> None:
    """验证无前缀对齐报告保留原列名且不提及前缀。"""
    block = report_of(
        sided("温度", [0]),
        sided("湿度", [0]),
        tolerance_ms=SECOND,
        right_prefix="",
    )["columns"]
    assert block.payload["added"] == ["湿度"]
    assert "前缀" not in block.payload["reason"]


def test_one_right_row_hit_by_sixty_left_rows_is_stated_outright() -> None:
    """验证单个右侧行被多次命中时报告标注最大命中次数告警。"""
    left = sided("温度", list(range(60)))
    right = sided("湿度", [0])
    bins = report_of(left, right, tolerance_ms=SECOND)["bins"]
    reuse = bins.payload["by_column"][1]
    assert reuse["key"] == "右行被命中次数"
    assert reuse["marks"] == [
        {"at": 60.0, "label": "最多被命中", "intent": "warning"}
    ]
    assert reuse["high"] == 60.0


def test_a_right_row_nobody_used_falls_off_the_reuse_axis() -> None:
    """验证未被命中的右侧行在复用次数分布中单独计入轴外统计。"""
    left = sided("温度", [0])
    right = sided("湿度", [0, 999 * SECOND])
    reuse = report_of(left, right, tolerance_ms=500)["bins"].payload[
        "by_column"
    ][1]
    assert reuse["off_axis"] == {"label": "从没被用上", "count": 1}


def test_the_gap_histogram_draws_the_tolerance_and_the_median() -> None:
    """验证时刻差分布标出容差线与中位差线。"""
    left = sided("温度", [0, 100, 200])
    right = sided("湿度", [0, 100, 200])
    gaps = report_of(left, right, tolerance_ms=SECOND)["bins"].payload[
        "by_column"
    ][0]
    assert (gaps["low"], gaps["high"]) == (0.0, float(SECOND))
    assert gaps["marks"] == [
        {"at": float(SECOND), "label": "容差", "intent": "danger"},
        {"at": 0.0, "label": "中位差", "intent": "info"},
    ]


def test_a_join_that_matched_nothing_draws_no_median_line() -> None:
    """验证无任何匹配行时时刻差分布不绘制中位差线。"""
    left = sided("温度", [0, SECOND])
    right = sided("湿度", [999 * SECOND])
    gaps = report_of(left, right, tolerance_ms=500, how="left")["bins"].payload[
        "by_column"
    ][0]
    assert [mark["label"] for mark in gaps["marks"]] == ["容差"]
    assert gaps["off_axis"] == {"label": "超出容差没对上", "count": 2}


def test_the_rows_that_matched_nothing_fall_off_the_gap_axis() -> None:
    """验证未匹配行在时刻差分布中计入轴外统计。"""
    left = sided("温度", [0, 999 * SECOND])
    right = sided("湿度", [0])
    gaps = report_of(left, right, tolerance_ms=500)["bins"].payload[
        "by_column"
    ][0]
    assert gaps["off_axis"] == {"label": "超出容差没对上", "count": 1}
    assert sum(gaps["bins"]) == 1.0


def wide_side(prefix: str, moments: list[int]) -> Frame:
    """一份 60 列的宽帧。

    Args: prefix, moments。
    """
    keys = tuple(
        f"{prefix}很长的列名字第{index}列" for index in range(WIDE_COLUMNS)
    )
    rows: tuple[tuple[CellValue, ...], ...] = tuple(
        tuple(float(moment % 97) for _ in keys) for moment in moments
    )
    return Frame(
        columns=tuple(
            FrameColumn(key=key, name=key, dtype="number") for key in keys
        ),
        rows=rows,
        index=tuple(moments),
    )


def test_the_worst_load_still_fits_the_report_budget() -> None:
    """验证宽表大行数对齐报告仍符合报告体积预算。"""
    left = wide_side("左", [index * SECOND for index in range(WIDE_ROWS)])
    right = wide_side("右", [index * SECOND + 7 for index in range(WIDE_ROWS)])
    operator, _ = registry.build(
        "ledger_join", {"tolerance_ms": SECOND, "right_prefix": "右_"}
    )
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"left": left, "right": right})
    report = report_budget.fit_report(operator.report())
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES


def test_a_join_that_never_ran_says_nothing() -> None:
    """验证尚未执行的对齐算子返回空报告。"""
    operator, _ = registry.build("ledger_join", {})
    assert operator.report() == ()
