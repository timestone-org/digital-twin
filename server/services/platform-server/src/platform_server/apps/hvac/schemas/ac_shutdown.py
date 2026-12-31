"""关机事件面与历史关机预测对比的对外模型。"""

import uuid
from typing import Literal

from pydantic import Field

from platform_server.apps.hvac.schemas.ac_compliance import (
    EffectiveComplianceOut,
)
from platform_server.apps.hvac.schemas.ac_startup import Readings
from platform_server.apps.hvac.schemas.ac_startup_prediction import (
    PredictionAccuracyBlockOut,
    PredictionSource,
    PredictionVersionRefOut,
    StartupPredictionBackfillOut,
)
from platform_server.apps.hvac.schemas.common import OutputModel, Utc


class ShutdownEpisodeOut(OutputModel):
    """一次全房关机事件及对应失标预测留存。"""

    started_at: Utc
    running_set: list[str]
    lost_at: Utc | None
    loss_minutes: int | None
    hold_minutes: int | None
    outcome: str
    readings: Readings
    temp_slope_5m: float | None = None
    humidity_slope_5m: float | None = None
    is_excluded: bool
    exclusion_reason: str | None
    compliance: list[EffectiveComplianceOut] = Field(
        default_factory=list[EffectiveComplianceOut]
    )
    predicted_loss_minutes: float | None = None
    predicted_model_id: uuid.UUID | None = None
    predicted_model_version_id: uuid.UUID | None = None
    prediction_source: Literal["recorded", "backfilled"] | None = None


class ShutdownPredictionPointOut(OutputModel):
    """单次可对比关机的实测失标与预测失标点（供散点图与误差趋势图）。"""

    started_at: Utc
    running_set: list[str]
    actual_minutes: int
    predicted_loss_minutes: float
    prediction_source: PredictionSource
    predicted_model_version_id: uuid.UUID


class ShutdownPredictionSummaryOut(OutputModel):
    """房间历史/线上关机预测 vs 实际对比总览。"""

    total_episodes: int
    predicted_episodes: int
    missing_predictions: int
    overall: PredictionAccuracyBlockOut
    recorded: PredictionAccuracyBlockOut
    backfilled: PredictionAccuracyBlockOut
    versions: list[PredictionVersionRefOut]
    points: list[ShutdownPredictionPointOut]
    is_points_truncated: bool
    latest_backfill: StartupPredictionBackfillOut | None
