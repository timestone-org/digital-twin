"""源行到判定帧的掩码与达标判定单元测试。"""

import math
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services.ac_live_readings import (
    original_values,
    raw_readings,
)
from platform_server.apps.hvac.services.ac_source_reader import SourceRow
from platform_server.apps.hvac.services.ac_startup_frames import (
    build_frames,
    numeric_values,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    extract_episodes,
)

BASE = datetime(2026, 3, 1, 0, 0, tzinfo=UTC)  # 单测基准时刻
# 单测车间温度达标区间
TEMP_BAND = MetricBand(lower=Decimal("22.00"), upper=Decimal("26.00"))
# 单测车间湿度达标区间
HUMIDITY_BAND = MetricBand(lower=Decimal("50.00"), upper=Decimal("60.00"))
BANDS = {  # 单测默认达标范围映射
    METRIC_WORKSHOP_TEMP: TEMP_BAND,
    METRIC_WORKSHOP_HUMIDITY: HUMIDITY_BAND,
}
K11 = RoomUnit(serial="K11", bands=BANDS)  # 单测一号测试机组
K12 = RoomUnit(serial="K12", bands=BANDS)  # 单测二号测试机组


def at(minute: int) -> datetime:
    """返回相对基准时刻偏移指定分钟的时刻。

    Args: minute。
    """
    return BASE + timedelta(minutes=minute)


def row(
    minute: int,
    *,
    celsius: object = 24.0,
    humidity: object = 55.0,
    frequency: object = 40.0,
) -> SourceRow:
    """构造单行源数据测试样本。

    Args: minute, celsius, humidity, frequency。
    """
    return SourceRow(
        ts=at(minute),
        values={
            METRIC_WORKSHOP_TEMP: celsius,
            METRIC_WORKSHOP_HUMIDITY: humidity,
            METRIC_FAN_FREQUENCY: frequency,
            "supply_air_temp": 18.0,
        },
    )


def test_a_frame_is_valid_only_when_every_unit_reported() -> None:
    """验证仅当房间全部机组均有读数时该帧有效。"""
    frames = build_frames([K11, K12], {"K11": [row(0)], "K12": []})
    assert len(frames) == 1
    assert frames[0].is_valid is False
    assert frames[0].is_compliant is False


def test_a_zeroed_workshop_temperature_makes_the_frame_invalid() -> None:
    """验证整行温度与频率同时清零时该帧判定无效。"""
    frames = build_frames([K11], {"K11": [row(0, celsius=0.0, frequency=0.0)]})
    assert frames[0].is_valid is False


@pytest.mark.parametrize("celsius", [273305.0, -30.0], ids=["huge", "below"])
def test_a_temperature_spike_makes_the_frame_invalid(celsius: float) -> None:
    """验证超出合理范围的温度读数使该帧判定无效。

    Args: celsius。
    """
    frames = build_frames([K11], {"K11": [row(0, celsius=celsius)]})
    assert frames[0].is_valid is False


@pytest.mark.parametrize(
    "celsius", [-20.0, 60.0], ids=["at-the-floor", "at-the-ceiling"]
)
def test_the_plausible_temperature_range_is_inclusive(celsius: float) -> None:
    """验证合理温度范围包含上下边界。

    Args: celsius。
    """
    frames = build_frames([K11], {"K11": [row(0, celsius=celsius)]})
    assert frames[0].is_valid is True


def test_a_null_fan_frequency_is_not_a_stopped_unit() -> None:
    """验证风机频率为空值时该帧无效且不计入停机。"""
    frames = build_frames([K11], {"K11": [row(0, frequency=None)]})
    assert frames[0].is_valid is False
    assert frames[0].running == frozenset()


@pytest.mark.parametrize(
    "kwargs",
    [{"humidity": None}, {"celsius": None}],
    ids=["humidity", "temperature"],
)
def test_a_missing_decision_metric_makes_the_frame_invalid(
    kwargs: dict[str, object],
) -> None:
    """验证缺失任一判定指标时该帧判定无效。

    Args: kwargs。
    """
    frames = build_frames([K11], {"K11": [row(0, **kwargs)]})
    assert frames[0].is_valid is False


def test_a_non_numeric_source_value_counts_as_missing() -> None:
    """验证非数值源字段按缺失处理并使该帧无效。"""
    frames = build_frames([K11], {"K11": [row(0, frequency="40")]})
    assert frames[0].is_valid is False


def test_running_carries_the_units_with_a_positive_fan_frequency() -> None:
    """验证运行集合仅包含风机频率大于零的机组。"""
    frames = build_frames(
        [K11, K12], {"K11": [row(0)], "K12": [row(0, frequency=0.0)]}
    )
    assert frames[0].running == frozenset({"K11"})


def test_compliance_requires_every_unit_inside_its_own_band() -> None:
    """验证房间达标要求每台机组均处于各自配置范围内。"""
    frames = build_frames(
        [K11, K12], {"K11": [row(0)], "K12": [row(0, celsius=27.0)]}
    )
    assert frames[0].is_valid is True
    assert frames[0].is_compliant is False


@pytest.mark.parametrize(
    "celsius", [22.0, 26.0], ids=["at-the-lower", "at-the-upper"]
)
def test_the_band_bounds_are_inclusive(celsius: float) -> None:
    """验证达标范围边界值视为达标。

    Args: celsius。
    """
    frames = build_frames([K11], {"K11": [row(0, celsius=celsius)]})
    assert frames[0].is_compliant is True


def test_a_missing_bound_does_not_constrain_that_side() -> None:
    """验证未配置的上下边界不对该侧施加限制。"""
    unit = RoomUnit(
        serial="K11",
        bands={METRIC_WORKSHOP_TEMP: MetricBand(lower=None, upper=None)},
    )
    frames = build_frames([unit], {"K11": [row(0, celsius=-19.0)]})
    assert frames[0].is_compliant is True


def test_a_unit_without_any_band_is_trivially_compliant() -> None:
    """验证未配置达标范围的机组直接视为达标。"""
    unit = RoomUnit(serial="K11", bands={})
    frames = build_frames([unit], {"K11": [row(0, celsius=45.0)]})
    assert frames[0].is_compliant is True


def test_an_invalid_frame_is_never_compliant() -> None:
    """验证无效帧始终判定为未达标。"""
    frames = build_frames(
        [K11, K12], {"K11": [row(0)], "K12": [row(0, frequency=None)]}
    )
    assert frames[0].is_valid is False
    assert frames[0].is_compliant is False


def test_readings_carry_the_raw_values_including_nulls() -> None:
    """验证输出帧保留含空值在内的原始读数。"""
    frames = build_frames([K11], {"K11": [row(0, humidity=None)]})
    assert frames[0].readings == {
        "K11": {
            METRIC_WORKSHOP_TEMP: 24.0,
            METRIC_WORKSHOP_HUMIDITY: None,
            METRIC_FAN_FREQUENCY: 40.0,
            "supply_air_temp": 18.0,
        }
    }


def test_frames_come_out_ordered_by_time() -> None:
    """验证多机组乱序输入仍输出按时刻升序排列的帧序列。"""
    frames = build_frames(
        [K11, K12],
        {"K11": [row(2), row(0)], "K12": [row(1), row(2), row(0)]},
    )
    assert [item.ts for item in frames] == [at(0), at(1), at(2)]
    assert [item.is_valid for item in frames] == [True, False, True]


def test_a_unit_with_no_rows_leaves_every_frame_invalid() -> None:
    """验证任一机组缺少全部数据时所有帧均判定无效。"""
    frames = build_frames([K11, K12], {"K11": [row(0), row(1)]})
    assert [item.is_valid for item in frames] == [False, False]


def test_no_rows_at_all_yields_no_frames() -> None:
    """验证空源行输入返回空帧列表。"""
    assert build_frames([K11], {}) == []


def zeroing_rows() -> list[SourceRow]:
    """构造包含单分钟清零异常行的源数据序列。"""
    rows = [row(minute, celsius=28.0, frequency=0.0) for minute in range(30)]
    rows.extend(row(minute, celsius=27.0) for minute in range(30, 40))
    rows.append(row(40, celsius=0.0, frequency=0.0))
    rows.extend(row(minute, celsius=27.0) for minute in range(41, 50))
    rows.extend(row(minute) for minute in range(50, 71))
    return rows


def test_a_zeroed_minute_does_not_split_one_startup_into_two() -> None:
    """验证单分钟清零行不会将同一次开机事件拆分为两次。"""
    frames = build_frames([K11], {"K11": zeroing_rows()})
    episodes = extract_episodes(frames, rules=ExtractionRules())
    assert len(episodes) == 1
    assert episodes[0].started_at == at(30)
    assert episodes[0].complied_at == at(50)
    assert episodes[0].duration_minutes == 20
    assert episodes[0].outcome == "usable"


def test_numeric_values_accepts_decimal_and_finite_numbers() -> None:
    """验证十进制与有限数值统一转换为有限浮点数。"""
    source_row = SourceRow(
        ts=at(0),
        values={
            "decimal_pos": Decimal("24.25"),
            "decimal_zero": Decimal("0.00"),
            "decimal_neg": Decimal("-5.5"),
            "int_val": 40,
            "float_val": 55.5,
        },
    )
    assert numeric_values(source_row) == {
        "decimal_pos": 24.25,
        "decimal_zero": 0.0,
        "decimal_neg": -5.5,
        "int_val": 40.0,
        "float_val": 55.5,
    }


@pytest.mark.parametrize(
    "raw",
    [
        True,
        False,
        math.nan,
        math.inf,
        -math.inf,
        Decimal("NaN"),
        Decimal("sNaN"),
        Decimal("Infinity"),
        Decimal("-Infinity"),
        Decimal("1e400"),
        10**400,
        "24.5",
        None,
    ],
    ids=[
        "bool-true",
        "bool-false",
        "float-nan",
        "float-inf",
        "float-ninf",
        "decimal-nan",
        "decimal-snan",
        "decimal-inf",
        "decimal-ninf",
        "decimal-overflow",
        "int-overflow",
        "string",
        "none",
    ],
)
def test_numeric_values_drops_bool_non_finite_and_non_numeric(
    raw: object,
) -> None:
    """验证布尔值、非有限数、溢出大数与非数值转为缺测。

    Args: raw。
    """
    source_row = SourceRow(ts=at(0), values={"metric": raw})
    assert numeric_values(source_row) == {"metric": None}


def test_build_frames_handles_decimal_readings_and_rejects_bool_readings() -> (
    None
):
    """验证十进制读数参与达标判定且布尔值不被当作数值。"""
    decimal_frames = build_frames(
        [K11],
        {
            "K11": [
                row(
                    0,
                    celsius=Decimal("24.50"),
                    humidity=Decimal("55.25"),
                    frequency=Decimal("35.00"),
                )
            ]
        },
    )
    assert decimal_frames[0].is_valid is True
    assert decimal_frames[0].is_compliant is True
    assert decimal_frames[0].running == frozenset({"K11"})

    bool_frames = build_frames(
        [K11],
        {"K11": [row(0, celsius=True, humidity=55.0, frequency=True)]},
    )
    assert bool_frames[0].is_valid is False
    assert bool_frames[0].running == frozenset()


def test_build_frames_rejects_duplicate_timestamps_for_same_unit() -> None:
    """验证同一机组出现重复采样时刻时抛出异常。"""
    shanghai = timezone(timedelta(hours=8))
    duplicate_same_tz = [row(0, celsius=24.0), row(0, celsius=28.0)]
    with pytest.raises(ValueError, match="K11"):
        build_frames([K11], {"K11": duplicate_same_tz})

    duplicate_equiv_tz = [
        row(0, celsius=24.0),
        SourceRow(
            ts=at(0).astimezone(shanghai),
            values=dict(row(0, celsius=28.0).values),
        ),
    ]
    with pytest.raises(ValueError, match="K11"):
        build_frames([K11], {"K11": duplicate_equiv_tz})


def test_live_readings_helpers_share_decimal_and_bool_semantics() -> None:
    """验证实时读数转换函数保留十进制数并剔除布尔值与非有限数。"""
    source_row = SourceRow(
        ts=at(0),
        values={
            METRIC_WORKSHOP_TEMP: Decimal("24.50"),
            METRIC_WORKSHOP_HUMIDITY: Decimal("55.00"),
            METRIC_FAN_FREQUENCY: True,
            "supply_air_temp": Decimal("NaN"),
        },
    )
    assert original_values(source_row)[METRIC_WORKSHOP_TEMP] == 24.5
    assert original_values(source_row)[METRIC_FAN_FREQUENCY] is None
    assert original_values(source_row)["supply_air_temp"] is None
    assert raw_readings(source_row)[METRIC_WORKSHOP_HUMIDITY] == 55.0
    assert raw_readings(source_row)[METRIC_FAN_FREQUENCY] is None
