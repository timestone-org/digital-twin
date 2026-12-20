"""训练前样本甄别与异常时长剔除规则的单元测试。"""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from integration.legacy_hvac.training import (
    MIN_SAMPLES,
    InsufficientSamples,
    train,
)

from platform_server.apps.hvac.modeling.curation import (
    curate,
    is_instantly_compliant,
)
from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
    instant_compliance,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)

BASE = datetime(2026, 3, 1, tzinfo=UTC)  # 测试事件起始基准时刻
TZ = "Asia/Shanghai"  # 测试房间时区
# 温度达标区间
_TEMPERATURE_BAND = MetricBand(lower=Decimal(18), upper=Decimal(26))
_HUMIDITY_BAND = MetricBand(lower=None, upper=Decimal(60))  # 湿度达标区间

UNITS = (  # 测试机组及其指标达标范围配置
    RoomUnit(
        serial="K01",
        bands={
            METRIC_WORKSHOP_TEMP: _TEMPERATURE_BAND,
            METRIC_WORKSHOP_HUMIDITY: _HUMIDITY_BAND,
        },
    ),
    RoomUnit(serial="K02", bands={METRIC_WORKSHOP_TEMP: _TEMPERATURE_BAND}),
)


def episode(
    *,
    temperature: float,
    minutes: int,
    humidity: float | None = 50.0,
    index: int = 0,
) -> EpisodeSample:
    """构造包含统一温湿度读数的测试开机事件样本。

    Args: temperature, minutes, humidity, index。
    """
    values: dict[str, float | None] = {
        METRIC_WORKSHOP_TEMP: temperature,
        METRIC_WORKSHOP_HUMIDITY: humidity,
    }
    return EpisodeSample(
        conditions=StartConditions(
            started_at=BASE + timedelta(hours=index),
            running_set=("K01",),
            idle_minutes=120,
            readings={"K01": dict(values), "K02": dict(values)},
        ),
        duration_minutes=minutes,
    )


def test_an_in_band_start_that_claims_a_duration_is_dropped() -> None:
    """验证带内开机却记录正时长的矛盾样本会被剔除并计数。"""
    found = curate(
        [episode(temperature=24.0, minutes=12)], units=UNITS, timezone=TZ
    )
    assert found.kept == ()
    assert found.contradictory_count == 1


def test_an_in_band_start_with_zero_duration_stays() -> None:
    """验证带内开机且零时长的有效样本会被保留。"""
    found = curate(
        [episode(temperature=24.0, minutes=0)], units=UNITS, timezone=TZ
    )
    assert len(found.kept) == 1
    assert found.contradictory_count == 0


def test_an_out_of_band_start_keeps_its_duration() -> None:
    """验证带外开机且带正时长的样本会被保留。"""
    found = curate(
        [episode(temperature=29.0, minutes=20)], units=UNITS, timezone=TZ
    )
    assert len(found.kept) == 1


def test_an_out_of_band_start_with_zero_duration_is_counted_not_dropped() -> (
    None
):
    """验证带外零时长样本仅计数而不被剔除。"""
    found = curate(
        [episode(temperature=29.0, minutes=0)], units=UNITS, timezone=TZ
    )
    assert len(found.kept) == 1
    assert found.contradictory_count == 0
    assert found.unexplained_zero_count == 1


def test_only_one_metric_out_of_band_is_enough_to_be_uncompliant() -> None:
    """验证任一受限指标越界即判定为未达标。"""
    assert not is_instantly_compliant(
        episode(temperature=24.0, minutes=0, humidity=70.0),
        UNITS,
        timezone=TZ,
    )


def test_a_missing_reading_is_not_read_as_compliant() -> None:
    """验证指标读数缺失时不会被判为瞬时达标。"""
    sample = episode(temperature=24.0, minutes=12, humidity=None)
    assert not is_instantly_compliant(sample, UNITS, timezone=TZ)
    assert len(curate([sample], units=UNITS, timezone=TZ).kept) == 1


def test_a_unit_absent_from_the_readings_is_not_read_as_compliant() -> None:
    """验证机组缺少起始帧读数时不会被判为瞬时达标。"""
    extra = RoomUnit(
        serial="K09", bands={METRIC_WORKSHOP_TEMP: _TEMPERATURE_BAND}
    )
    sample = episode(temperature=24.0, minutes=12)
    assert not is_instantly_compliant(sample, (*UNITS, extra), timezone=TZ)


def test_a_unit_without_any_band_never_blocks_compliance() -> None:
    """验证未配置达标范围的机组不阻断整体达标判定。"""
    free = RoomUnit(serial="K03", bands={})
    sample = episode(temperature=24.0, minutes=0)
    sample.conditions.readings["K03"] = {}
    assert is_instantly_compliant(sample, (*UNITS, free), timezone=TZ)


def test_an_empty_unit_list_never_reports_compliant() -> None:
    """验证空机组列表不会被判为瞬时达标。"""
    assert not is_instantly_compliant(
        episode(temperature=24.0, minutes=12), (), timezone=TZ
    )


@pytest.mark.parametrize(
    ("units", "sample"),
    [
        ((), episode(temperature=24.0, minutes=0)),
        (UNITS, episode(temperature=24.0, minutes=0, humidity=None)),
        (UNITS, episode(temperature=29.0, minutes=0)),
        (UNITS, episode(temperature=24.0, minutes=0)),
    ],
)
def test_curation_and_the_mixture_share_one_compliance_rule(
    units: tuple[RoomUnit, ...], sample: EpisodeSample
) -> None:
    """验证样本甄别与预测入口复用同一瞬时达标判定口径。

    Args: units, sample。
    """
    expected = (
        instant_compliance(sample.conditions, units=units, timezone=TZ) == 1.0
    )
    found = is_instantly_compliant(sample, units, timezone=TZ)
    assert found is expected


def test_the_count_says_how_many_were_dropped() -> None:
    """验证剔除矛盾样本的统计计数准确。"""
    rows = [
        episode(temperature=24.0, minutes=at % 3, index=at) for at in range(9)
    ]
    found = curate(rows, units=UNITS, timezone=TZ)
    assert found.contradictory_count == 6
    assert found.unexplained_zero_count == 0
    assert len(found.kept) == 3


def test_a_fresh_batch_shows_zero_on_both_counters() -> None:
    """验证一致样本批的矛盾与未解释零值计数均为零。"""
    rows = [
        episode(temperature=24.0, minutes=0, index=0),
        episode(temperature=29.0, minutes=20, index=1),
    ]
    found = curate(rows, units=UNITS, timezone=TZ)
    assert found.contradictory_count == 0
    assert found.unexplained_zero_count == 0
    assert len(found.kept) == 2


def test_durations_over_the_normal_operation_limit_are_excluded() -> None:
    """验证超出正常运行时长上限的样本会被剔除并计数。"""
    rows = [
        episode(temperature=29.0, minutes=60, index=0),
        episode(temperature=29.0, minutes=61, index=1),
        episode(temperature=29.0, minutes=100, index=2),
    ]
    found = curate(rows, units=UNITS, timezone=TZ)
    assert [row.duration_minutes for row in found.kept] == [60]
    assert found.overlong_episode_count == 2


def test_the_training_floor_is_checked_after_long_duration_exclusion() -> None:
    """验证最小训练样本门槛在剔除超长时长样本之后校验。"""
    rows = [
        episode(temperature=29.0, minutes=20, index=index)
        for index in range(MIN_SAMPLES - 1)
    ]
    rows.append(episode(temperature=29.0, minutes=61, index=MIN_SAMPLES))
    with pytest.raises(InsufficientSamples, match="29") as caught:
        train(rows, units=UNITS, timezone=TZ, half_life_days=180.0)
    assert caught.value.overlong_episode_count == 1
    assert "60 分钟" in str(caught.value)


def test_the_sample_floor_counts_only_what_survives_curation() -> None:
    """验证最小训练样本门槛仅统计甄别后保留下来的样本。"""
    rows = [
        episode(temperature=29.0, minutes=12, index=at)
        for at in range(MIN_SAMPLES)
    ]
    rows[0] = episode(temperature=24.0, minutes=12, index=0)
    with pytest.raises(InsufficientSamples, match=str(MIN_SAMPLES - 1)):
        train(rows, units=UNITS, timezone=TZ, half_life_days=180.0)
