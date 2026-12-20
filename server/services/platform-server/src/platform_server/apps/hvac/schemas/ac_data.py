"""数据集目录、数据源绑定、达标范围与原始数据的入参与出参。"""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Self

from pydantic import Field, PositiveInt, model_validator

from platform_server.apps.hvac.models.ac_data_binding import (
    MAX_SOURCE_OBJECT_LENGTH,
)
from platform_server.apps.hvac.schemas.common import (
    ExactDecimal,
    InputModel,
    OutputModel,
    Utc,
)

MAX_METRIC_LIMITS = 64  # 单台空调达标范围条目上限
MIN_SERIES_POINTS = 100  # 折线图采样点数下限
MAX_SERIES_POINTS = 2000  # 折线图采样点数上限
DEFAULT_SERIES_POINTS = 1000  # 折线图默认采样点数


@dataclass(frozen=True)
class TimeWindow:
    """一次取数的时间区间，左闭右开。两端都是 UTC aware。"""

    start: datetime
    end: datetime


@dataclass(frozen=True)
class SeriesOptions:
    """聚合序列的取数选项，包含逗号分隔指标与点数上限。"""

    metrics: str
    max_points: int


class MetricOut(OutputModel):
    """描述数据集目录中的单个指标元数据。"""

    key: str
    name: str
    unit: str
    group: str
    is_limitable: bool
    is_charted_by_default: bool


class DatasetOut(OutputModel):
    """目录里的一个数据集。"""

    key: str
    name: str
    description: str
    metrics: list[MetricOut]


class SourceObjectOut(OutputModel):
    """外部库里一个可绑定的对象。`caption` 取不到时给 null。"""

    name: str
    caption: str | None
    row_count_hint: int | None


class AcDataBindingOut(OutputModel):
    """一条数据源绑定。"""

    dataset: str
    source_object: str
    created_at: Utc
    updated_at: Utc


class AcDataBindingPutIn(InputModel):
    """设置绑定。数据集在路径上，故这里只有对象名。"""

    source_object: str = Field(
        min_length=1, max_length=MAX_SOURCE_OBJECT_LENGTH
    )


_MAX_LIMIT_MAGNITUDE = Decimal("1000000")  # 达标范围绝对值上限
_LIMIT_SCALE = Decimal("0.01")  # 达标范围最小精度


class MetricLimitIn(InputModel):
    """一个指标的达标范围。两端都省略等同于不配置该指标。"""

    metric: str
    lower_limit: ExactDecimal | None = None
    upper_limit: ExactDecimal | None = None

    @model_validator(mode="after")
    def check_bounds_precision(self) -> Self:
        """校验达标范围上下限的量级与两位小数精度。"""
        for bound in (self.lower_limit, self.upper_limit):
            if bound is not None and (
                not bound.is_finite()
                or abs(bound) >= _MAX_LIMIT_MAGNITUDE
                or bound != bound.quantize(_LIMIT_SCALE)
            ):
                raise ValueError("达标范围最多六位整数、两位小数")
        return self


class MetricLimitOut(OutputModel):
    """一个指标的达标范围。单边为 null 表示该侧不限制。"""

    metric: str
    lower_limit: ExactDecimal | None
    upper_limit: ExactDecimal | None


class MetricLimitsPutIn(InputModel):
    """覆盖式设置一台空调的全部达标范围，未出现的指标会被清除。"""

    items: list[MetricLimitIn] = Field(max_length=MAX_METRIC_LIMITS)


class MetricLimitsOut(OutputModel):
    """一台空调的全部达标范围。"""

    items: list[MetricLimitOut]


class DatasetsOut(OutputModel):
    """数据集目录。"""

    items: list[DatasetOut]


class SourceObjectsOut(OutputModel):
    """可绑定对象清单。"""

    items: list[SourceObjectOut]


class AcDataBindingsOut(OutputModel):
    """一台空调的全部绑定。"""

    items: list[AcDataBindingOut]


class RawSampleOut(OutputModel):
    """表示单个时刻的原始测点采样行，缺测值保持为空。"""

    ts: Utc
    workshop_temp_avg: float | None
    workshop_humidity_avg: float | None
    ac_temp_setpoint: float | None
    ac_humidity_setpoint: float | None
    fresh_air_temp: float | None
    fresh_air_humidity: float | None
    supply_air_temp: float | None
    supply_air_humidity: float | None
    return_air_temp: float | None
    return_air_humidity: float | None
    mixed_air_temp: float | None
    mixed_air_humidity: float | None
    chilled_water_supply_temp: float | None
    chilled_water_supply_pressure: float | None
    heat_steam_temp: float | None
    heat_steam_pressure: float | None
    humidify_steam_temp: float | None
    humidify_steam_pressure: float | None
    fan_frequency: float | None


class LiveReadingValuesOut(OutputModel):
    """表示一台机组当下的关键读数，缺测与异常温度保持为空。"""

    workshop_temp_avg: float | None
    workshop_humidity_avg: float | None
    fresh_air_temp: float | None
    fresh_air_humidity: float | None
    chilled_water_supply_temp: float | None
    ac_temp_setpoint: float | None = None
    ac_humidity_setpoint: float | None = None
    supply_air_temp: float | None = None
    supply_air_humidity: float | None = None
    return_air_temp: float | None = None
    return_air_humidity: float | None = None
    mixed_air_temp: float | None = None
    mixed_air_humidity: float | None = None
    chilled_water_supply_pressure: float | None = None
    heat_steam_temp: float | None = None
    heat_steam_pressure: float | None = None
    humidify_steam_temp: float | None = None
    humidify_steam_pressure: float | None = None
    fan_frequency: float | None = None
    outdoor_temp: float | None = None
    outdoor_humidity: float | None = None


class LiveUnitReadingOut(OutputModel):
    """表示一台机组在回看窗口内的最新可用读数及运行状态。"""

    serial: str
    sampled_at: Utc | None
    is_running: bool | None
    raw_values: LiveReadingValuesOut | None = None
    raw_sampled_at: Utc | None = None
    readings: LiveReadingValuesOut


class LiveReadingsOut(OutputModel):
    """表示房间当下的读数快照，仅包含已绑定数据源的机组。"""

    as_of: Utc
    prediction_at: Utc | None = None
    idle_minutes: int | None = None
    lookback_minutes: PositiveInt
    units: list[LiveUnitReadingOut]


class SeriesPointOut(OutputModel):
    """聚合序列上的一个桶。整桶全空的指标给 null，不给 0。"""

    ts: Utc
    values: dict[str, float | None]


class RawSeriesOut(OutputModel):
    """表示聚合序列响应，包含服务端选定的时间桶宽与采样点。"""

    interval_minutes: PositiveInt
    metrics: list[str]
    points: list[SeriesPointOut]
