"""达标时长模型面的对外模型。口径见 docs/AC_MODEL_DESIGN.md §5。"""

import uuid
from typing import Annotated, Self

from pydantic import Field, model_validator

from platform_server.apps.hvac.model_statuses import MIN_HALF_LIFE_DAYS
from platform_server.apps.hvac.prediction_modes import (
    PredictionMode,
    includes_startup,
)
from platform_server.apps.hvac.schemas.ac_compliance import (
    EffectiveComplianceOut,
)
from platform_server.apps.hvac.schemas.common import (
    InputModel,
    Label,
    OutputModel,
    RoomRef,
    Utc,
    UtcIn,
    WorkshopRef,
)

MAX_DESCRIPTION = 500  # 模型描述最大长度
_MAX_HALF_LIFE_DAYS = 3650.0  # 时间衰减半衰期上限（天）


class ErrorStatsOut(OutputModel):
    """表示一组折外预测的误差与置信区间统计。"""

    count: int
    mae: float
    medae: float
    rmse: float
    coverage: float
    mean_width: float
    r2: float | None
    reliability: str


class MetricsBlockOut(OutputModel):
    """表示整体与热行两套折外预测评估指标。"""

    count: int
    mae: float
    medae: float
    rmse: float
    coverage: float
    mean_width: float
    r2: float | None
    reliability: str
    hot: ErrorStatsOut | None
    zero_count: int | None
    zero_hit_rate: float | None
    hot_hit_rate: float | None


class ModelMetricsOut(OutputModel):
    """表示总体及按服务组合分组的评估结果，无样本组合为空。"""

    overall: MetricsBlockOut
    by_set: dict[str, MetricsBlockOut | None]


class AcModelOut(OutputModel):
    """表示单个达标时长模型的完整对外信息。"""

    id: uuid.UUID
    name: str
    description: str | None
    room: RoomRef
    workshop: WorkshopRef
    prediction_mode: PredictionMode = "both"
    serving_sets: list[list[str]]
    half_life_days: float
    status: str
    error: str | None
    training_pipeline_id: uuid.UUID | None = None
    workflow_run_id: uuid.UUID | None = None
    feature_version: int | None
    trained_at: Utc | None
    sample_count: int | None
    window_start: Utc | None
    window_end: Utc | None
    precomputed_batch_id: uuid.UUID | None = None
    metrics: ModelMetricsOut | None
    is_batch_stale: bool
    is_feature_stale: bool
    created_by: str
    created_at: Utc
    updated_at: Utc


class AcModelCreateIn(InputModel):
    """定义建模入参。口径见 AC_MODEL_DESIGN §1。"""

    room_id: uuid.UUID
    training_pipeline_id: uuid.UUID | None = None
    name: Label
    startup_workflow_version_id: uuid.UUID | None = None
    shutdown_workflow_version_id: uuid.UUID | None = None
    description: str | None = Field(default=None, max_length=MAX_DESCRIPTION)
    prediction_mode: PredictionMode = "startup"
    serving_sets: list[list[str]] = Field(default_factory=list[list[str]])
    half_life_days: float = Field(
        default=180.0, ge=MIN_HALF_LIFE_DAYS, le=_MAX_HALF_LIFE_DAYS
    )

    @model_validator(mode="after")
    def check_startup_sets(self) -> Self:
        """校验预测模式、工作流来源与服务组合的一致性。"""
        if (
            self.prediction_mode == "shutdown"
            and self.startup_workflow_version_id is not None
        ):
            raise ValueError("仅关机配置不能采用开机工作流")
        if (
            self.prediction_mode == "startup"
            and self.shutdown_workflow_version_id is not None
        ):
            raise ValueError("仅开机配置不能采用关机工作流")
        if not (
            self.training_pipeline_id
            or self.startup_workflow_version_id
            or self.shutdown_workflow_version_id
        ):
            raise ValueError("请先绑定本房间的工作流或采用已训练的工作流版本")
        if self.training_pipeline_id and self.prediction_mode == "both":
            raise ValueError("每个训练工作流须明确选择开机达标或关机失标")
        if self.prediction_mode == "both" and not (
            self.startup_workflow_version_id
            and self.shutdown_workflow_version_id
        ):
            raise ValueError("双用途预测配置需分别提供开机和关机工作流版本")
        if (
            self.startup_workflow_version_id is not None
            and self.startup_workflow_version_id
            == self.shutdown_workflow_version_id
        ):
            raise ValueError("开机和关机不能采用同一个工作流版本")
        if self.training_pipeline_id and (
            self.startup_workflow_version_id
            or self.shutdown_workflow_version_id
        ):
            raise ValueError("开机预测请选择训练工作流或已训练版本中的一种")
        if includes_startup(self.prediction_mode) and not self.serving_sets:
            raise ValueError("开机预测至少需要一个服务组合")
        return self


class AcModelPatchIn(InputModel):
    """定义模型改名、改描述或调整服务组合的入参。"""

    name: Label | None = None
    description: str | None = Field(default=None, max_length=MAX_DESCRIPTION)
    serving_sets: list[list[str]] | None = None


class AcVersionAdoptIn(InputModel):
    """采用已完成训练的固定版本。"""

    version_id: uuid.UUID


class AcModelRetrainIn(InputModel):
    """可明确选择已经计算好的开机事件批次。"""

    training_pipeline_id: uuid.UUID | None = None
    precomputed_batch_id: uuid.UUID | None = None


class ModelPredictionOut(OutputModel):
    """一条折外预测与实际的对比。"""

    started_at: Utc
    running_set: list[str]
    actual_minutes: int
    p10: float
    p50: float
    p90: float
    fold: int


# 仅接受有限浮点数
FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]


class PredictReadingsIn(InputModel):
    """定义试算时单台机组的读数，缺测时省略字段。"""

    sampled_at: UtcIn | None = None
    raw_sampled_at: UtcIn | None = None
    raw_values: dict[Label, FiniteFloat | None] | None = None
    workshop_temp_avg: FiniteFloat | None = None
    workshop_humidity_avg: FiniteFloat | None = None
    fresh_air_temp: FiniteFloat | None = None
    fresh_air_humidity: FiniteFloat | None = None
    chilled_water_supply_temp: FiniteFloat | None = None
    ac_temp_setpoint: FiniteFloat | None = None
    ac_humidity_setpoint: FiniteFloat | None = None
    supply_air_temp: FiniteFloat | None = None
    supply_air_humidity: FiniteFloat | None = None
    return_air_temp: FiniteFloat | None = None
    return_air_humidity: FiniteFloat | None = None
    mixed_air_temp: FiniteFloat | None = None
    mixed_air_humidity: FiniteFloat | None = None
    chilled_water_supply_pressure: FiniteFloat | None = None
    heat_steam_temp: FiniteFloat | None = None
    heat_steam_pressure: FiniteFloat | None = None
    humidify_steam_temp: FiniteFloat | None = None
    humidify_steam_pressure: FiniteFloat | None = None
    fan_frequency: FiniteFloat | None = None
    outdoor_temp: FiniteFloat | None = None
    outdoor_humidity: FiniteFloat | None = None


class PredictIn(InputModel):
    """定义试算的假想开机条件入参。"""

    running_set: list[str] = Field(min_length=1)
    readings: dict[str, PredictReadingsIn] = Field(default_factory=dict)
    at: UtcIn | None = None
    idle_minutes: int | None = Field(default=None, ge=0)


class PredictOut(OutputModel):
    """定义试算结果，包含分位达标时长、可靠性与外推标记。"""

    p10: float | None
    p50: float
    p90: float | None
    interval_width_minutes: float | None
    instant_probability: float | None
    reliability: str | None
    is_in_serving_sets: bool
    is_dedicated: bool
    selection_model_id: uuid.UUID | None = None
    trained_at: Utc

    workflow_model_version_id: uuid.UUID | None = None
    effective_at: Utc | None = None
    compliance: list[EffectiveComplianceOut] = Field(
        default_factory=list[EffectiveComplianceOut]
    )
    timezone: str = "Asia/Shanghai"


class RecommendIn(InputModel):
    """定义推荐对比的起始条件入参。"""

    readings: dict[str, PredictReadingsIn] = Field(default_factory=dict)
    at: UtcIn | None = None
    idle_minutes: int | None = Field(default=None, ge=0)

    comparison_units: list[Label] = Field(
        default_factory=list[Label], max_length=6
    )


class RecommendEntryOut(OutputModel):
    """表示推荐结果中单个服务组合的评估项。"""

    running_set: list[str]
    set_key: str
    p10: float | None
    p50: float
    p90: float | None
    interval_width_minutes: float | None
    instant_probability: float | None
    reliability: str | None
    is_dedicated: bool
    is_recommended: bool
    is_in_serving_sets: bool = True
    workflow_model_version_id: uuid.UUID | None = None


class RecommendOut(OutputModel):
    """表示按达标速度排序后的服务组合推荐结果。"""

    items: list[RecommendEntryOut]
    selection_model_id: uuid.UUID | None = None
    trained_at: Utc
    effective_at: Utc | None = None
    compliance: list[EffectiveComplianceOut] = Field(
        default_factory=list[EffectiveComplianceOut]
    )
    timezone: str = "Asia/Shanghai"
