"""验证八种报告块构造函数的结构契约与各项数量上限。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import reporting
from platform_server.apps.modeling.operators.reporting import (
    BLOCK_KINDS,
    NOTE_ALERT,
    NOTE_HINT,
    TIER_LARGE,
    ZONES,
    BlockAt,
    CellChange,
    ColumnBins,
    ColumnChange,
    ModelStructure,
    Pdp,
    RowCounts,
    Scale,
    TimeAxis,
)


def at(zone: Any = "step") -> BlockAt:
    """构造测试用报告块位置元数据。

    Args: zone。
    """
    return BlockAt(zone=zone, title="标题", port="frame", tier=TIER_LARGE)


def items(count: int) -> list[dict[str, Any]]:
    """构造指定长度的测试明细项列表。

    Args: count。
    """
    return [{"key": f"c{index}"} for index in range(count)]


def test_a_block_carries_the_placement_it_was_given() -> None:
    """验证报告块原样保留传入的位置、标题、端口和档位信息。"""
    block = reporting.rows_block(at(), RowCounts(before=10, after=8))
    assert (block.zone, block.port, block.title, block.tier) == (
        "step",
        "frame",
        "标题",
        TIER_LARGE,
    )
    assert block.kind == "rows"


def test_row_counts_keep_both_ratios_apart() -> None:
    """验证行数块分别记录配置比例与实际比例。"""
    counts = RowCounts(
        before=100,
        after=90,
        dropped=10,
        dropped_blank=4,
        ratio_configured=0.05,
        ratio_actual=0.1,
    )
    payload = reporting.rows_block(at(), counts).payload
    assert payload["ratio_configured"] == 0.05
    assert payload["ratio_actual"] == 0.1
    assert payload["dropped_blank"] == 4


def test_rows_caps_the_funnel_and_the_per_column_reasons() -> None:
    """验证行数块对漏斗阶段和按列归因列表各自执行上限截断。"""
    payload = reporting.rows_block(
        at(),
        RowCounts(before=1, after=1),
        funnel=items(50),
        by_column=items(50),
    ).payload
    assert len(payload["funnel"]) == reporting.MAX_FUNNEL
    assert len(payload["by_column"]) == reporting.MAX_ROW_COLUMNS


def test_rows_records_how_many_levels_there_were_before_the_cut() -> None:
    """验证行数块保留漏斗截断前的总级数。"""
    payload = reporting.rows_block(
        at(), RowCounts(before=1, after=1), funnel=items(9)
    ).payload
    assert (payload["funnel_total"], len(payload["funnel"])) == (9, 6)


def test_rows_says_the_funnel_is_whole_when_it_fits() -> None:
    """验证漏斗级数恰好未超上限时记录完整总数。"""
    payload = reporting.rows_block(
        at(), RowCounts(before=1, after=1), funnel=items(6)
    ).payload
    assert payload["funnel_total"] == 6


def test_columns_caps_both_name_lists_and_the_dtype_table() -> None:
    """验证列变更块截断增删列名列表及类型变更表并记录总数。"""
    change = ColumnChange(
        added=[f"a{index}" for index in range(200)],
        removed=[f"r{index}" for index in range(200)],
        kept=3,
        dtype_before=items(50),
        reason="独热展开",
    )
    payload = reporting.columns_block(at(), change).payload
    assert len(payload["added"]) == reporting.MAX_COLUMN_NAMES
    assert len(payload["removed"]) == reporting.MAX_COLUMN_NAMES
    assert len(payload["dtype_before"]) == reporting.MAX_DTYPE_BEFORE
    assert payload["added_total"] == 200
    assert payload["removed_total"] == 200
    assert payload["dtype_before_total"] == 50
    assert payload["reason"] == "独热展开"


@pytest.mark.parametrize(("names", "dtypes"), [(0, 0), (60, 12), (61, 13)])
def test_column_totals_distinguish_a_full_list_from_a_cut(
    names: int, dtypes: int
) -> None:
    """验证列变更总数在未截断与截断场景下均保持准确。

    Args: names, dtypes。
    """
    payload = reporting.columns_block(
        at(),
        ColumnChange(
            added=[f"a{seat}" for seat in range(names)],
            removed=[f"r{seat}" for seat in range(names)],
            dtype_before=items(dtypes),
        ),
    ).payload
    assert payload["added_total"] == payload["removed_total"] == names
    assert payload["dtype_before_total"] == dtypes
    assert len(payload["added"]) == len(payload["removed"]) == min(names, 60)
    assert len(payload["dtype_before"]) == min(dtypes, 12)


def test_cells_caps_the_columns_and_the_samples_inside_each() -> None:
    """验证单元格变更块同时截断列数及每列样例数。"""
    changes = [
        CellChange(
            key=f"c{index}",
            changed=index,
            samples=[float(step) for step in range(20)],
        )
        for index in range(50)
    ]
    payload = reporting.cells_block(at(), changes).payload
    assert len(payload["by_column"]) == reporting.MAX_CELL_COLUMNS
    assert all(
        len(item["samples"]) == reporting.MAX_SAMPLES
        for item in payload["by_column"]
    )


def test_fits_keeps_train_rows_and_total_rows_apart() -> None:
    """验证拟合块分开记录训练行数与总行数并截断列明细。"""
    payload = reporting.fits_block(
        at(),
        method="mean",
        train_rows=160,
        total_rows=200,
        by_column=items(200),
    ).payload
    assert (payload["train_rows"], payload["total_rows"]) == (160, 200)
    assert len(payload["by_column"]) == reporting.MAX_FIT_COLUMNS


def test_bins_caps_the_columns_the_buckets_and_the_marks() -> None:
    """验证分桶块分别截断列数、桶数与标记数。"""
    by_column = [
        ColumnBins(
            key=f"c{index}",
            bins=[float(step) for step in range(100)],
            marks=items(20),
            off_axis={"label": "上界之外", "count": 3},
        )
        for index in range(30)
    ]
    payload = reporting.bins_block(at(), by_column).payload
    assert len(payload["by_column"]) == reporting.MAX_BIN_COLUMNS
    first = payload["by_column"][0]
    assert len(first["bins"]) == reporting.MAX_BINS
    assert len(first["marks"]) == reporting.MAX_MARKS
    assert first["off_axis"] == {"label": "上界之外", "count": 3}


def test_bins_carries_the_dropped_share_of_each_bucket() -> None:
    """验证分桶块同步保留并截断各桶丢弃行数数组。"""
    over = reporting.MAX_BINS + 5
    column = ColumnBins(
        key="c0",
        bins=[float(step) for step in range(over)],
        dropped=[1.0] * over,
    )
    first = reporting.bins_block(at(), [column]).payload["by_column"][0]
    assert first["dropped"] == [1.0] * reporting.MAX_BINS
    assert len(first["dropped"]) == len(first["bins"])


def test_bins_carries_the_name_of_each_bar_and_caps_it_alike() -> None:
    """验证分桶块同步保留并截断各桶标签列表。"""
    over = reporting.MAX_BINS + 5
    column = ColumnBins(
        key="c0",
        bins=[float(step) for step in range(over)],
        labels=[f"第{step}段" for step in range(over)],
    )
    first = reporting.bins_block(at(), [column]).payload["by_column"][0]
    assert first["labels"][0] == "第0段"
    assert len(first["labels"]) == reporting.MAX_BINS


def test_bins_without_names_says_so_with_an_empty_list() -> None:
    """验证未提供标签的分桶块返回空标签列表。"""
    first = reporting.bins_block(at(), [ColumnBins(key="c0")]).payload[
        "by_column"
    ][0]
    assert first["labels"] == []


def test_bins_carries_the_normal_curve_when_the_column_has_one() -> None:
    """验证分桶块原样透传正态参考曲线参数或空值。"""
    with_curve = ColumnBins(key="c0", bins=[1.0], curve={"mean": 0.5, "sd": 2})
    payload = reporting.bins_block(at(), [with_curve, ColumnBins(key="c1")])
    assert payload.payload["by_column"][0]["curve"] == {"mean": 0.5, "sd": 2}
    assert payload.payload["by_column"][1]["curve"] is None


def test_bins_without_off_axis_says_none_instead_of_an_empty_shell() -> None:
    """验证无轴外数据时分桶块的轴外字段为空值。"""
    payload = reporting.bins_block(at(), [ColumnBins(key="c0")]).payload
    assert payload["by_column"][0]["off_axis"] is None


def test_axis_caps_occupancy_gaps_and_segments() -> None:
    """验证时间轴块分别截断占用率、断档和区段列表。"""
    axis = TimeAxis(
        bucket_ms=3_600_000,
        tz_offset_minutes=480,
        actual_since="2026-09-01T00:00:00Z",
        actual_until="2026-09-02T00:00:00Z",
        occupancy=[float(index) for index in range(500)],
        gaps=items(50),
        segments=items(50),
    )
    payload = reporting.axis_block(at(), axis).payload
    assert len(payload["occupancy"]) == reporting.MAX_OCCUPANCY
    assert len(payload["gaps"]) == reporting.MAX_GAPS
    assert len(payload["segments"]) == reporting.MAX_SEGMENTS
    assert payload["actual_since"] == "2026-09-01T00:00:00Z"


def test_breakdown_carries_its_own_scale_instead_of_the_metrics_dict() -> None:
    """验证分解块保留独立单位、口径和基准线并截断条目。"""
    scale = Scale(label="ΔR²", unit="", score_kind="delta_r2", baseline=0.0)
    payload = reporting.breakdown_block(at(), scale, items(200)).payload
    assert payload["unit"] == ""
    assert payload["score_kind"] == "delta_r2"
    assert payload["baseline"] == 0.0
    assert len(payload["items"]) == reporting.MAX_ITEMS


def test_structure_caps_every_one_of_its_six_parts() -> None:
    """验证模型结构块分别截断全部六个子字段。"""
    structure = ModelStructure(
        importances=items(200),
        ranges=items(200),
        tree={"depth": 3, "nodes": items(100)},
        pdp=[
            Pdp(
                key=f"c{index}",
                points=[[float(step), 1.0] for step in range(50)],
            )
            for index in range(30)
        ],
        loadings=[[float(col) for col in range(40)] for _ in range(40)],
        explained=[float(index) for index in range(50)],
    )
    payload = reporting.structure_block(at(), structure).payload
    assert len(payload["importances"]) == reporting.MAX_IMPORTANCES
    assert len(payload["ranges"]) == reporting.MAX_RANGES
    assert len(payload["tree"]["nodes"]) == reporting.MAX_TREE_NODES
    assert len(payload["pdp"]) == reporting.MAX_PDP
    assert len(payload["pdp"][0]["points"]) == reporting.MAX_PDP_POINTS
    assert len(payload["loadings"]) == reporting.MAX_LOADINGS
    assert len(payload["loadings"][0]) == reporting.MAX_LOADING_WIDTH
    assert len(payload["explained"]) == reporting.MAX_EXPLAINED


def test_structure_without_a_tree_says_none() -> None:
    """验证无代表树时模型结构块的树字段为空值。"""
    payload = reporting.structure_block(at(), ModelStructure()).payload
    assert payload["tree"] is None


def test_every_kind_in_the_roster_has_a_constructor() -> None:
    """验证全部登记的报告块类型均具有对应构造函数。"""
    built = {block.kind for block in every_block()}
    assert built == set(BLOCK_KINDS)
    assert len(BLOCK_KINDS) == 8


def test_every_block_lands_in_a_known_zone() -> None:
    """验证报告块区位仅限于已定义的五类区位集合。"""
    for zone in ZONES:
        block = reporting.rows_block(at(zone), RowCounts(before=1, after=1))
        assert block.zone in ZONES
    assert ZONES == ("step", "stats", "charts", "formula", "table")


def test_a_block_outside_the_charts_zone_carries_no_main_picture_mark() -> None:
    """验证非图区的报告块不包含主次图标记字段。"""
    block = reporting.rows_block(at(), RowCounts(before=1, after=1))
    assert "is_primary" not in block.payload


def test_a_chart_carries_the_main_picture_mark_it_was_given() -> None:
    """验证图区报告块原样保留传入的主次图标记。"""
    for is_primary in (True, False):
        block = reporting.bins_block(
            BlockAt(
                zone="charts",
                title="标题",
                port="frame",
                tier=TIER_LARGE,
                is_primary=is_primary,
            ),
            [ColumnBins(key="c0")],
        )
        assert block.payload["is_primary"] is is_primary


def test_the_two_kinds_of_note_share_one_key_and_say_which_they_are() -> None:
    """验证告警与提示说明统一挂载到 notes 列表并过滤空文本。"""
    plain = reporting.rows_block(at(), RowCounts(before=1, after=1))
    made = reporting.annotated(
        reporting.annotated(plain, NOTE_ALERT, ("会读错的那句", "")),
        NOTE_HINT,
        ("口径那句",),
    )
    assert made.payload["notes"] == [
        {"level": "alert", "text": "会读错的那句"},
        {"level": "hint", "text": "口径那句"},
    ]
    assert "notes" not in reporting.annotated(plain, NOTE_HINT, ("",)).payload


def test_annotating_a_block_changes_nothing_but_the_notes() -> None:
    """验证附加说明不改变报告块原有的类型、区位、标题和载荷数据。"""
    plain = reporting.rows_block(at(), RowCounts(before=1, after=1))
    made = reporting.annotated(plain, NOTE_HINT, ("一句",))
    assert (made.kind, made.zone, made.title, made.tier) == (
        plain.kind,
        plain.zone,
        plain.title,
        plain.tier,
    )
    assert made.payload["before"] == 1


def every_block() -> list[Any]:
    """构造全部八种报告块的示例列表。"""
    return [
        reporting.rows_block(at(), RowCounts(before=1, after=1)),
        reporting.columns_block(at(), ColumnChange()),
        reporting.cells_block(at(), [CellChange(key="c0", changed=1)]),
        reporting.fits_block(at(), method="mean", train_rows=1, total_rows=1),
        reporting.bins_block(at(), [ColumnBins(key="c0")]),
        reporting.axis_block(at(), TimeAxis()),
        reporting.breakdown_block(at(), Scale(), []),
        reporting.structure_block(at(), ModelStructure()),
    ]
