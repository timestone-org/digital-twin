"""验证时间特征报告的新增列、时区口径与取值分布。"""

from datetime import UTC, datetime
from typing import Any

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    registry,
)
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.operators.timeblocks import TZ_ALERT
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES
from unit.modeling_fakes import alerts_of

YEAR_ROWS = 366 * 24  # 闰年全年逐时样本行数
HOUR_MS = 3600 * 1000  # 单小时毫秒数
# 全部支持的时间特征项
ALL_PARTS = ["hour", "dayofweek", "month", "dayofyear", "is_weekend"]
ALL_BUCKETS = 24 + 7 + 12 + 12 + 2  # 五类特征全部展开的桶总数


def moment_at(year: int, month: int, day: int, hour: int = 0) -> int:
    """返回指定 UTC 日期时间的毫秒时间戳。

    Args: year, month, day, hour。
    """
    return int(datetime(year, month, day, hour, tzinfo=UTC).timestamp() * 1000)


def frame_at(moments: list[int]) -> Frame:
    """构造带指定时间索引的单列测试数据帧。Args: moments。"""
    return Frame(
        columns=(FrameColumn(key="温度", name="温度", dtype="number"),),
        rows=tuple((float(seat),) for seat in range(len(moments))),
        index=tuple(moments),
    )


def blocks_of(
    frame: Frame, *, tz: int = 480, parts: list[str] | None = None
) -> dict[str, ReportBlock]:
    """执行时间特征算子并返回按类型索引的报告块。

    Args: frame, tz, parts。
    """
    operator, _ = registry.build("time_feature", {"parts": parts or ["hour"]})
    operator.bind_runtime(tz_offset_minutes=tz, split_plan=None)
    operator.run({"frame": frame})
    return {block.kind: block for block in operator.report()}


def items_of(blocks: dict[str, ReportBlock]) -> list[dict[str, Any]]:
    """提取分布报告块中的条目列表。Args: blocks。"""
    listed: list[dict[str, Any]] = blocks["breakdown"].payload["items"]
    return listed


def item_of(blocks: dict[str, ReportBlock], name: str) -> dict[str, Any]:
    """按名称从分布报告块中查找条目。Args: blocks, name。"""
    return next(item for item in items_of(blocks) if item["name"] == name)


def test_a_time_feature_that_never_ran_says_nothing() -> None:
    """验证未执行的时间特征算子不产生报告块。"""
    operator, _ = registry.build("time_feature", {})
    assert operator.report() == ()


def test_the_hours_are_counted_in_the_business_time_zone() -> None:
    """验证小时分布按业务时区统计。"""
    frame = frame_at([moment_at(2026, 1, 1)])
    east = blocks_of(frame, tz=480)
    assert item_of(east, "小时·8 时")["value"] == 1
    assert item_of(east, "小时·0 时")["value"] == 0
    utc = blocks_of(frame, tz=0)
    assert item_of(utc, "小时·0 时")["value"] == 1
    assert item_of(utc, "小时·8 时")["value"] == 0


def test_every_bucket_shows_up_even_the_ones_nobody_landed_in() -> None:
    """验证空计数的时间分桶仍完整呈现在分布中。"""
    blocks = blocks_of(
        frame_at([moment_at(2026, 3, 2, hour) for hour in (9, 10, 11)]),
        parts=ALL_PARTS,
    )
    assert len(items_of(blocks)) == ALL_BUCKETS
    assert item_of(blocks, "小时·3 时")["value"] == 0
    assert item_of(blocks, "小时·17 时")["value"] == 1
    assert item_of(blocks, "星期·周一")["value"] == 3
    assert item_of(blocks, "星期·周日")["value"] == 0


def test_the_year_day_is_folded_into_local_months() -> None:
    """验证年内第几天按本地业务时区折算至对应月份桶。"""
    blocks = blocks_of(
        frame_at([moment_at(2026, 12, 31, 23)]),
        parts=["dayofyear"],
    )
    assert len(items_of(blocks)) == 12
    assert item_of(blocks, "年内第几天·1 月")["value"] == 1
    assert item_of(blocks, "年内第几天·12 月")["value"] == 0


def test_the_weekend_share_is_a_ratio_not_a_mean() -> None:
    """验证周末分布占比按整帧样本比例计算。"""
    blocks = blocks_of(
        frame_at(
            [
                moment_at(2026, 3, 2, 12),
                moment_at(2026, 3, 3, 12),
                moment_at(2026, 3, 4, 12),
                moment_at(2026, 3, 7, 12),
            ]
        ),
        parts=["is_weekend"],
    )
    assert item_of(blocks, "是否周末·周末")["value"] == 1
    assert item_of(blocks, "是否周末·周末")["ratio"] == 0.25
    assert item_of(blocks, "是否周末·工作日")["value"] == 3


def test_the_axis_block_states_the_offset_and_the_real_span() -> None:
    """验证时间轴报告块记录偏移量、起止时间与时区告警。"""
    blocks = blocks_of(
        frame_at([moment_at(2026, 1, 1), moment_at(2026, 1, 2, 5)])
    )
    payload = blocks["axis"].payload
    assert payload["tz_offset_minutes"] == 480
    assert payload["actual_since"] == "2026-01-01T00:00:00+00:00"
    assert payload["actual_until"] == "2026-01-02T05:00:00+00:00"
    assert alerts_of(blocks["axis"]) == [TZ_ALERT.format(zone="UTC+08:00")]


def test_a_negative_offset_prints_with_its_minutes() -> None:
    """验证非整小时负时区偏移量按小时分钟格式展示。"""
    blocks = blocks_of(frame_at([moment_at(2026, 1, 1)]), tz=-330)
    assert blocks["columns"].payload["reason"] == (
        "按业务时区 UTC-05:30 从每一行的时刻造了 1 列"
    )
    assert alerts_of(blocks["axis"]) == [TZ_ALERT.format(zone="UTC-05:30")]


def test_the_columns_block_names_what_was_made() -> None:
    """验证列报告块准确记录新增列名与保留列总数。"""
    operator, _ = registry.build(
        "time_feature", {"parts": ["hour", "is_weekend"]}
    )
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    produced = operator.run({"frame": frame_at([moment_at(2026, 1, 1)])})
    frame = produced["frame"]
    assert isinstance(frame, Frame)
    payload = {block.kind: block for block in operator.report()}[
        "columns"
    ].payload
    assert payload["added"] == ["ts_hour", "ts_is_weekend"]
    assert list(frame.keys) == ["温度", "ts_hour", "ts_is_weekend"]
    assert payload["kept"] == 3


def test_the_worst_time_load_still_fits_the_report_budget() -> None:
    """验证全年逐时全特征场景下报告体积满足预算上限。"""
    start = moment_at(2026, 1, 1)
    operator, _ = registry.build("time_feature", {"parts": ALL_PARTS})
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run(
        {
            "frame": frame_at(
                [start + hour * HOUR_MS for hour in range(YEAR_ROWS)]
            )
        }
    )
    report = report_budget.fit_report(operator.report())
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES
    assert len(report["blocks"]) == 3
