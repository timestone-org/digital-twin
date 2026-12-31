"""验证时间重采样算子报告块的压缩统计、时区轴信息、断档与预算边界。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    CellValue,
    Frame,
    FrameColumn,
    registry,
)
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.operators.resample import (
    BUCKET_SIZE_KEY,
    NOTE_NO_ROWS,
)
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES

KEY = "读数"  # 测试数值列名。
HOUR_MS = 3_600_000  # 一小时对应的毫秒数。
DAY_MS = 86_400_000  # 一天对应的毫秒数。
# 东八区相对 UTC 的分钟偏移量。
TZ_MINUTES = 480
# 最坏负载场景的逐小时采样总行数。
YEAR_ROWS = 366 * 24


def frame_of(moments: list[int]) -> Frame:
    """按给定时间戳序列构造单列数值测试数据帧。

    Args: moments。
    """
    rows: tuple[tuple[CellValue, ...], ...] = tuple(
        (float(index),) for index in range(len(moments))
    )
    return Frame(
        columns=(FrameColumn(key=KEY, name=KEY, dtype="number"),),
        rows=rows,
        index=tuple(moments),
    )


def report_of(
    frame: Frame, *, tz: int = 0, **config: Any
) -> dict[str, ReportBlock]:
    """执行重采样并按块类型汇总报告块映射。

    Args: frame, tz, config。
    """
    operator, _ = registry.build("resample", config)
    operator.bind_runtime(tz_offset_minutes=tz, split_plan=None)
    operator.run({"frame": frame})
    return {block.kind: block for block in operator.report()}


def stages_of(frame: Frame, **config: Any) -> dict[str, dict[str, Any]]:
    """提取重采样行数报告块中的漏斗阶段映射。

    Args: frame, config。
    """
    rows = report_of(frame, **config)["rows"]
    stages: list[dict[str, Any]] = rows.payload["funnel"]
    return {stage["name"]: stage for stage in stages}


def test_a_resample_that_never_ran_says_nothing() -> None:
    """验证未执行过的重采样算子返回空报告。"""
    operator, _ = registry.build("resample", {"bucket": "1h"})
    assert operator.report() == ()


def test_the_compression_ratio_counts_rows_in_against_buckets_out() -> None:
    """验证压缩比按输入行数与输出桶数准确计算。"""
    moments = [index * HOUR_MS // 4 for index in range(16)]
    rows = report_of(frame_of(moments), bucket="1h")["rows"]
    assert rows.payload["before"] == 16
    assert rows.payload["after"] == 4
    assert rows.payload["ratio_actual"] == 0.25


def test_folding_rows_together_is_not_dropping_them() -> None:
    """验证合并到桶内的行不计入丢弃行数。"""
    moments = [index * HOUR_MS // 4 for index in range(16)]
    rows = report_of(frame_of(moments), bucket="1h")["rows"]
    assert rows.payload["dropped"] == 0
    assert rows.payload["ratio_configured"] is None


def test_the_funnel_separates_the_empty_buckets_from_the_occupied_ones() -> (
    None
):
    """验证漏斗分别统计总桶数、有数据桶数与空桶数。"""
    stages = stages_of(frame_of([0, HOUR_MS, 3 * HOUR_MS]), bucket="1h")
    assert stages["时段内的桶"]["value"] == 4
    assert stages["有数据的桶"]["value"] == 3
    assert stages["空桶"]["value"] == 1


def test_an_empty_frame_says_the_bucket_count_is_unknown_not_zero() -> None:
    """验证空数据帧的桶数统计标记为未知并附说明。"""
    stages = stages_of(frame_of([]), bucket="1h")
    assert stages["时段内的桶"]["value"] is None
    assert stages["时段内的桶"]["note"] == NOTE_NO_ROWS
    assert stages["空桶"]["value"] is None


def test_the_axis_carries_the_business_time_zone_it_bucketed_by() -> None:
    """验证时间轴报告保留分桶使用的业务时区偏移及起始时刻。"""
    axis = report_of(frame_of([20 * HOUR_MS]), tz=TZ_MINUTES, bucket="1d")[
        "axis"
    ]
    assert axis.payload["tz_offset_minutes"] == TZ_MINUTES
    assert axis.payload["actual_since"] == "1970-01-01T16:00:00+00:00"


def test_the_same_rows_bucketed_by_utc_land_on_another_day() -> None:
    """验证 UTC 时区下时间轴起点按 UTC 零点对齐。"""
    axis = report_of(frame_of([20 * HOUR_MS]), tz=0, bucket="1d")["axis"]
    assert axis.payload["tz_offset_minutes"] == 0
    assert axis.payload["actual_since"] == "1970-01-01T00:00:00+00:00"


def test_the_axis_names_the_bucket_width_in_milliseconds() -> None:
    """验证时间轴报告以毫秒记录桶宽。"""
    axis = report_of(frame_of([0, HOUR_MS]), bucket="1h")["axis"]
    assert axis.payload["bucket_ms"] == HOUR_MS


def test_a_gap_is_measured_in_the_buckets_that_have_no_row() -> None:
    """验证断档区间按缺失桶数及起止边界准确记录。"""
    moments = [0, HOUR_MS, 2 * HOUR_MS, 3 * HOUR_MS, 20 * HOUR_MS]
    axis = report_of(frame_of(moments), bucket="1h")["axis"]
    gaps: list[dict[str, Any]] = axis.payload["gaps"]
    assert gaps[0]["since"] == 3 * HOUR_MS
    assert gaps[0]["until"] == 20 * HOUR_MS
    assert gaps[0]["missing"] == 16


def test_the_bucket_sizes_land_in_a_histogram() -> None:
    """验证各桶行数分布正确汇总至直方图块。"""
    moments = [0, 0, 0, 0, HOUR_MS, HOUR_MS, HOUR_MS, HOUR_MS, 2 * HOUR_MS]
    column = report_of(frame_of(moments), bucket="1h")["bins"].payload[
        "by_column"
    ][0]
    assert column["key"] == BUCKET_SIZE_KEY
    assert column["low"] == 1.0
    assert column["high"] == 4.0
    assert column["bins"][0] == 1.0
    assert column["bins"][-1] == 2.0
    assert sum(column["bins"]) == 3.0


def test_the_single_row_buckets_get_a_warning_line() -> None:
    """验证存在单行桶时直方图输出对应数量警示标记。"""
    moments = [0, 0, HOUR_MS, 2 * HOUR_MS]
    column = report_of(frame_of(moments), bucket="1h")["bins"].payload[
        "by_column"
    ][0]
    assert column["marks"] == [
        {"at": 1.0, "label": "单行桶 2 个", "intent": "warning"}
    ]


def test_no_warning_line_when_every_bucket_holds_more_than_one_row() -> None:
    """验证不存在单行桶时不输出警示标记。"""
    moments = [0, 0, HOUR_MS, HOUR_MS]
    column = report_of(frame_of(moments), bucket="1h")["bins"].payload[
        "by_column"
    ][0]
    assert column["marks"] == []


def broken_frame() -> Frame:
    """构造跨度 366 天且周期断档的测试数据帧。"""
    return frame_of(
        [
            index * HOUR_MS + (index // 100) * 10 * HOUR_MS
            for index in range(YEAR_ROWS)
        ]
    )


def test_the_worst_load_still_fits_the_report_budget() -> None:
    """验证大跨度断档负载下报告仍满足单节点字节预算上限。"""
    operator, _ = registry.build("resample", {"bucket": "1m"})
    operator.bind_runtime(tz_offset_minutes=TZ_MINUTES, split_plan=None)
    operator.run({"frame": broken_frame()})
    report = report_budget.fit_report(operator.report())
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES


def test_the_worst_load_keeps_the_occupancy_and_the_gaps_within_bounds() -> (
    None
):
    """验证大跨度负载下占用率格数与断档条数均受上限约束。"""
    axis = report_of(broken_frame(), bucket="1m")["axis"]
    assert len(axis.payload["occupancy"]) == 200
    assert len(axis.payload["gaps"]) == 20


@pytest.mark.parametrize(
    ("bucket", "width"),
    [
        ("1m", 60_000),
        ("5m", 300_000),
        ("15m", 900_000),
        ("1h", 3_600_000),
        ("6h", 21_600_000),
        ("1d", 86_400_000),
    ],
)
def test_every_bucket_width_reaches_the_axis(bucket: str, width: int) -> None:
    """验证各档桶宽配置正确反映在时间轴报告中。

    Args: bucket, width。
    """
    axis = report_of(frame_of([0, DAY_MS]), bucket=bucket)["axis"]
    assert axis.payload["bucket_ms"] == width
