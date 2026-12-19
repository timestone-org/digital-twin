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

# 模型描述的长度上限：页面只给 200 字，留出余量给接口调用方
MAX_DESCRIPTION = 500
# 半衰期上限（天）：十年等于不衰减，再大就是在骗自己配了衰减
_MAX_HALF_LIFE_DAYS = 3650.0


class ErrorStatsOut(OutputModel):
    """一组折外预测的误差统计。`coverage` 标称 80%，显著更低说明区间在撒谎。"""

    count: int
    mae: float
    medae: float
    rmse: float
    coverage: float
    mean_width: float
    # 折外 p50 对实际的决定系数，可为负。⚠ null = 老评估没算过，或实际值没有
    # 离散度（含单样本）故无定义——不是 0 也不是 1
    r2: float | None
    # 按平均区间宽度分档：reliable / indicative / weak
    reliability: str


class MetricsBlockOut(OutputModel):
    """一组折外预测的评估：整体 + 热行（实际>0）单独一份。

    ⚠ 整体 MAE 被大量「一开机就已达标」的零行灌水，判断模型好坏看 `hot`；
    热行、判零与 R² 字段在老评估上是 None，重训后补齐。
    """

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
    # 零行判零率与热行判出率；对应的行不存在（或老评估）时为 None
    zero_hit_rate: float | None
    hot_hit_rate: float | None


class ModelMetricsOut(OutputModel):
    """总体 + 按服务组合的评估。⚠ 没样本的组合是 null 不是零。"""

    overall: MetricsBlockOut
    by_set: dict[str, MetricsBlockOut | None]


class AcModelOut(OutputModel):
    """一个模型的完整对外形态。

    ⚠ `failed` 行上的 `metrics` 可能仍是上一次成功的产物（重训失败保留
    上一份），配着 `error` 一起读。
    """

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
    # ⚠ 数据已更新（当前批次指纹 ≠ 训练时的）或特征口径已更新时提示重训；
    # 训练产物本身仍然可用，这两个位只是提示不是失效
    is_batch_stale: bool
    is_feature_stale: bool
    created_by: str
    created_at: Utc
    updated_at: Utc


class AcModelCreateIn(InputModel):
    """建模入参。服务组合选的是服务面不是训练集（AC_MODEL_DESIGN §1）。"""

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
        """启用开机预测时至少选择一个服务组合。"""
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
    """改名、改描述或改服务组合。⚠ 改组合就地重汇总评估，不触发重训。"""

    name: Label | None = None
    # 空串（含纯空白）即清空成 NULL；省略或 null 不改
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


# ⚠ JSON 里的 Infinity/NaN 一律拒绝：非有限值进了特征，模型推理当场抛异常。
# 越出可信区间的温度不在这里拒，由推理侧按缺测处理，与实时读数同一口径
FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]


class PredictReadingsIn(InputModel):
    """试算时一台机组的读数。⚠ 缺测就省略字段，不要填 0——0 是真实读数。"""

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
    """试算入参：一个假想的开机条件。

    `at` 省略即当下（决定时段与季节特征）；`idle_minutes` 省略按未知处理。
    """

    running_set: list[str] = Field(min_length=1)
    readings: dict[str, PredictReadingsIn] = Field(default_factory=dict)
    at: UtcIn | None = None
    idle_minutes: int | None = Field(default=None, ge=0)


class PredictOut(OutputModel):
    """试算结果：三分位达标时长与可靠性。

    ⚠ `is_in_serving_sets` 为假表示这是对服务组合之外的外推——不拒绝，
    但要说清楚。
    """

    p10: float | None
    p50: float
    p90: float | None
    interval_width_minutes: float | None
    # 开机即达标（时长 0）的概率，0~1
    instant_probability: float | None
    reliability: str | None
    is_in_serving_sets: bool
    # 真 = 这个组合的专属子模型在答话；假 = 组合样本不足，房间共用模型兜底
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
    """推荐入参：同一个起始条件，让全部服务组合同台比。

    字段口径同 `PredictIn`，只是不选组合——组合就是被比的对象。
    """

    readings: dict[str, PredictReadingsIn] = Field(default_factory=dict)
    at: UtcIn | None = None
    idle_minutes: int | None = Field(default=None, ge=0)

    comparison_units: list[Label] = Field(
        default_factory=list[Label], max_length=6
    )


class RecommendEntryOut(OutputModel):
    """推荐结果里一个组合的成绩。"""

    running_set: list[str]
    set_key: str
    p10: float | None
    p50: float
    p90: float | None
    interval_width_minutes: float | None
    instant_probability: float | None
    reliability: str | None
    is_dedicated: bool
    # 排序口径见 AC_MODEL_DESIGN §5.4：先比 p50，再比 p90，最后少开机组优先
    is_recommended: bool
    is_in_serving_sets: bool = True
    workflow_model_version_id: uuid.UUID | None = None


class RecommendOut(OutputModel):
    """推荐结果：全部服务组合按「更快达标」排好序，第一名带推荐标。"""

    items: list[RecommendEntryOut]
    selection_model_id: uuid.UUID | None = None
    trained_at: Utc
    effective_at: Utc | None = None
    compliance: list[EffectiveComplianceOut] = Field(
        default_factory=list[EffectiveComplianceOut]
    )
    timezone: str = "Asia/Shanghai"
