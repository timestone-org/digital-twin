"""开机事件历史预测对比摘要与异步补全任务的对外模型。"""

import uuid
from typing import Literal

from platform_server.apps.hvac.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

type PredictionSource = Literal["recorded", "backfilled"]
type BackfillStatus = Literal["queued", "running", "succeeded", "failed"]


class StartupPredictionBackfillIn(InputModel):
    """触发房间历史预测补全的入参。"""

    should_recompute_backfilled: bool = False


class StartupPredictionBackfillOut(OutputModel):
    """一次历史预测补全任务的进度与结果摘要。"""

    id: uuid.UUID
    room_id: uuid.UUID
    batch_id: uuid.UUID
    status: BackfillStatus
    should_recompute_backfilled: bool
    total_count: int
    processed_count: int
    predicted_count: int
    unavailable_count: int
    skipped_count: int
    error: str | None
    requested_by: str
    completed_at: Utc | None
    created_at: Utc
    updated_at: Utc


class StartupPredictionBackfillsOut(OutputModel):
    """房间最近的历史预测补全任务列表。"""

    items: list[StartupPredictionBackfillOut]


class PredictionAccuracyBlockOut(OutputModel):
    """一组可对比开机事件的误差统计，含零分钟与等待事件分项。"""

    sample_count: int
    mae: float | None
    rmse: float | None
    bias: float | None
    zero_count: int
    zero_mae: float | None
    waiting_count: int
    waiting_mae: float | None


class PredictionVersionRefOut(OutputModel):
    """在当前房间历史预测中出现过的模型版本统计。"""

    model_version_id: uuid.UUID
    model_id: uuid.UUID | None
    name: str | None
    version: int | None
    count: int
    recorded_count: int
    backfilled_count: int


class StartupPredictionPointOut(OutputModel):
    """单次可对比开机的实测与预测点（供散点图与误差趋势图）。"""

    started_at: Utc
    running_set: list[str]
    actual_minutes: int
    predicted_duration_minutes: float
    prediction_source: PredictionSource
    predicted_model_version_id: uuid.UUID


class StartupPredictionSummaryOut(OutputModel):
    """房间历史/线上开机预测 vs 实际对比总览。"""

    total_episodes: int
    predicted_episodes: int
    missing_predictions: int
    overall: PredictionAccuracyBlockOut
    recorded: PredictionAccuracyBlockOut
    backfilled: PredictionAccuracyBlockOut
    versions: list[PredictionVersionRefOut]
    points: list[StartupPredictionPointOut]
    is_points_truncated: bool
    latest_backfill: StartupPredictionBackfillOut | None
