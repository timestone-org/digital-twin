"""特征构建与瞬时达标判定口径的单元测试。"""

import math
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from integration.legacy_hvac.training import build_matrix

from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
    build_row,
    feature_names,
    instant_compliance,
)
from platform_server.apps.hvac.rooms import (
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.seasons import WinterPeriod

NOON_UTC = datetime(2026, 6, 15, 4, 0, tzinfo=UTC)  # 对应当地正午的基准时刻
TZ = "Asia/Shanghai"  # 测试房间时区


def unit(serial: str, *, upper: float | None = 26.0) -> RoomUnit:
    """构造带湿度上限及可选温度上限的测试机组。

    Args: serial, upper。
    """
    bands: dict[str, MetricBand] = {
        "workshop_humidity_avg": MetricBand(lower=None, upper=Decimal(60))
    }
    if upper is not None:
        bands["workshop_temp_avg"] = MetricBand(
            lower=Decimal(18), upper=Decimal(str(upper))
        )
    return RoomUnit(serial=serial, bands=bands)


UNITS = (unit("K11"), unit("K12"))  # 测试房间默认机组列表


def conditions(
    readings: dict[str, dict[str, float | None]],
    *,
    running: tuple[str, ...] = ("K11",),
    idle: int | None = 120,
) -> StartConditions:
    """构造用于特征构建测试的开机起始条件。

    Args: readings, running, idle。
    """
    return StartConditions(
        started_at=NOON_UTC,
        running_set=running,
        idle_minutes=idle,
        readings=readings,
    )


def by_name(row: list[float]) -> dict[str, float]:
    """将特征行向量按列名映射为字典。

    Args: row。
    """
    return dict(zip(feature_names(UNITS), row, strict=True))


def test_feature_names_scale_with_the_room() -> None:
    """验证特征列数量和运行指示列顺序随房间机组配置生成。"""
    names = feature_names(UNITS)
    assert names.index("run_K11") < names.index("run_K12")
    assert len(names) == 6 + len(UNITS) + 1 + 1 + 5 + 3 + 7 + 4 + len(UNITS)


def test_room_conditions_average_over_all_units() -> None:
    """验证车间初始条件特征基于全房间机组汇总。"""
    row = by_name(
        build_row(
            conditions(
                {
                    "K11": {"workshop_temp_avg": 30.0},
                    "K12": {"workshop_temp_avg": 28.0},
                }
            ),
            units=UNITS,
            timezone=TZ,
        )
    )
    assert row["mean_temp"] == 29.0
    assert row["worst_temp_over"] == 4.0
    assert row["temp_margin"] == 4.0


def test_the_worst_unit_is_seen_not_averaged_away() -> None:
    """验证最不利机组的超限程度会被独立保留而不被均值掩盖。"""
    row = by_name(
        build_row(
            conditions(
                {
                    "K11": {"workshop_temp_avg": 24.0},
                    "K12": {"workshop_temp_avg": 32.0},
                }
            ),
            units=UNITS,
            timezone=TZ,
        )
    )
    assert row["worst_temp_over"] == 6.0
    assert row["mean_temp"] == 28.0


def test_margin_is_negative_when_every_unit_is_inside_the_band() -> None:
    """验证全部机组达标时余量为负且超限量为零。"""
    row = by_name(
        build_row(
            conditions(
                {
                    "K11": {"workshop_temp_avg": 24.0},
                    "K12": {"workshop_temp_avg": 25.0},
                }
            ),
            units=UNITS,
            timezone=TZ,
        )
    )
    assert row["worst_temp_over"] == 0.0
    assert row["temp_margin"] == -1.0


def test_missing_readings_become_nan_not_zero() -> None:
    """验证缺失读数在特征中保留为缺失值而非零。"""
    row = by_name(build_row(conditions({}), units=UNITS, timezone=TZ))
    assert math.isnan(row["mean_temp"])
    assert math.isnan(row["worst_temp_over"])
    assert math.isnan(row["fresh_air_temp"])


def test_unknown_idle_is_nan_not_zero() -> None:
    """验证未知停机时长在特征中保留为缺失值而非零。"""
    row = by_name(
        build_row(conditions({}, idle=None), units=UNITS, timezone=TZ)
    )
    assert math.isnan(row["idle_minutes"])


def test_combination_indicators_follow_the_running_set() -> None:
    """验证运行组合指示列和运行台数与开启集合一致。"""
    row = by_name(
        build_row(conditions({}, running=("K12",)), units=UNITS, timezone=TZ)
    )
    assert row["run_K11"] == 0.0
    assert row["run_K12"] == 1.0
    assert row["running_count"] == 1.0


def test_auxiliary_readings_average_over_running_units_only() -> None:
    """验证外部辅助读数仅对运行机组汇总。"""
    row = by_name(
        build_row(
            conditions(
                {
                    "K11": {"fresh_air_temp": 33.0},
                    "K12": {"fresh_air_temp": 21.0},
                },
                running=("K11",),
            ),
            units=UNITS,
            timezone=TZ,
        )
    )
    assert row["fresh_air_temp"] == 33.0


def test_clock_features_use_the_room_local_time() -> None:
    """验证时间特征按房间本地时区计算。"""
    row = by_name(build_row(conditions({}), units=UNITS, timezone=TZ))
    assert row["is_work_hours"] == 1.0
    assert row["hour_sin"] == 0.0 or abs(row["hour_sin"]) < 1e-9
    assert row["hour_cos"] == -1.0 or abs(row["hour_cos"] + 1) < 1e-9


def test_a_unit_without_bands_does_not_fake_a_zero_exceedance() -> None:
    """验证未配置范围的指标不会产生虚假零超限量。"""
    units = (unit("K11", upper=None), unit("K12", upper=None))
    row = dict(
        zip(
            feature_names(units),
            build_row(
                conditions({"K11": {"workshop_temp_avg": 99.0}}),
                units=units,
                timezone=TZ,
            ),
            strict=True,
        )
    )
    assert math.isnan(row["worst_temp_over"])


def test_the_matrix_keeps_the_sample_order() -> None:
    """验证特征矩阵保持输入样本顺序。"""
    samples = [
        EpisodeSample(conditions=conditions({}, idle=idle), duration_minutes=1)
        for idle in (10, 20)
    ]
    matrix = build_matrix(samples, units=UNITS, timezone=TZ)
    names = feature_names(UNITS)
    at = names.index("idle_minutes")
    assert [row[at] for row in matrix] == [10.0, 20.0]


def test_setpoint_gap_needs_both_readings() -> None:
    """验证设定值偏差仅在当前值与设定值同时存在时计算。"""
    row = by_name(
        build_row(
            conditions(
                {
                    "K11": {
                        "workshop_temp_avg": 27.0,
                        "ac_temp_setpoint": 24.0,
                    },
                    "K12": {"workshop_temp_avg": 25.0},
                }
            ),
            units=UNITS,
            timezone=TZ,
        )
    )
    assert row["setpoint_temp_gap"] == 3.0


def test_spread_measures_the_room_gradient() -> None:
    """验证温湿度极差反映房间机组间读数跨度。"""
    row = by_name(
        build_row(
            conditions(
                {
                    "K11": {"workshop_temp_avg": 24.0},
                    "K12": {"workshop_temp_avg": 30.0},
                }
            ),
            units=UNITS,
            timezone=TZ,
        )
    )
    assert row["temp_spread"] == 6.0
    assert math.isnan(row["humidity_spread"])


@pytest.mark.parametrize("missing", [None, math.nan, math.inf])
def test_partial_readings_do_not_prove_instant_compliance(
    missing: float | None,
) -> None:
    """验证受限指标缺失或非有限值时瞬时达标结果为未知。

    Args: missing。
    """
    values = conditions(
        {
            "K11": {
                "workshop_temp_avg": 24.0,
                "workshop_humidity_avg": missing,
            },
            "K12": {"workshop_temp_avg": 25.0, "workshop_humidity_avg": 55.0},
        }
    )
    assert instant_compliance(values, units=UNITS, timezone=TZ) is None


def test_known_violation_dominates_missing_readings() -> None:
    """验证存在已知越界读数时即使其他读数缺失仍判定为未达标。"""
    values = conditions({"K11": {"workshop_temp_avg": 27.0}})
    assert instant_compliance(values, units=UNITS, timezone=TZ) == 0.0


def test_no_units_leave_instant_compliance_unknown() -> None:
    """验证无机组配置时瞬时达标结果为未知。"""
    assert instant_compliance(conditions({}), units=(), timezone=TZ) is None


def test_unconstrained_metrics_do_not_require_readings_for_compliance() -> None:
    """验证未受限指标缺测不影响瞬时达标判定。"""
    units = (unit("K11", upper=None),)
    values = conditions({"K11": {"workshop_humidity_avg": 55.0}})
    assert instant_compliance(values, units=units, timezone=TZ) == 1.0


def test_build_row_resolves_winter_season_once_per_unit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单行特征构建对每台机组仅执行一次季节判定并套用冬季范围。

    Args: monkeypatch。
    """
    calls = 0
    original_season_at = RoomUnit.season_at

    def counting_season_at(self: RoomUnit, at: datetime, timezone: str) -> str:
        """统计季节判定调用次数并转发调用。Args: self, at, timezone。"""
        nonlocal calls
        calls += 1
        return original_season_at(self, at, timezone)

    monkeypatch.setattr(RoomUnit, "season_at", counting_season_at)
    winter_unit = RoomUnit(
        serial="K11",
        bands={
            "workshop_temp_avg": MetricBand(
                lower=Decimal(18), upper=Decimal(26)
            )
        },
        winter_period=WinterPeriod(start="11-15", end="03-15"),
        winter_bands={
            "workshop_temp_avg": MetricBand(
                lower=Decimal(16), upper=Decimal(22)
            )
        },
    )
    jan_utc = datetime(2026, 1, 15, 4, 0, tzinfo=UTC)
    row = dict(
        zip(
            feature_names((winter_unit,)),
            build_row(
                StartConditions(
                    started_at=jan_utc,
                    running_set=("K11",),
                    idle_minutes=30,
                    readings={"K11": {"workshop_temp_avg": 24.0}},
                ),
                units=(winter_unit,),
                timezone=TZ,
            ),
            strict=True,
        )
    )
    assert calls == 1
    assert row["winter_K11"] == 1.0
    assert row["worst_temp_over"] == 2.0
