"""停机分析与空调自学习计划的对外形态。"""

import uuid
from typing import Literal

from pydantic import Field

from platform_server.apps.hvac.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
    UtcIn,
)


class ShutdownAnalysisOut(OutputModel):
    """按历史同口径样本给出建议或无法建议的原因。"""

    status: Literal[
        "recommended",
        "insufficient_samples",
        "no_compliance",
        "no_advance",
        "incomplete_sources",
    ]
    sample_count: int
    observed_minutes: int | None
    advance_minutes: int | None
    recommended_shutdown_at: Utc | None
    workflow_model_version_id: uuid.UUID | None = None


class AcTrainingScheduleIn(InputModel):
    """配置固定训练周期，使用修订号防止覆盖。"""

    is_enabled: bool
    interval_minutes: int = Field(ge=5, le=525600)
    first_run_at: UtcIn | None = None
    expected_revision: int = Field(ge=0)


class AcTrainingScheduleOut(OutputModel):
    """当前周期与最近一轮自动训练结论。"""

    is_enabled: bool = False
    interval_minutes: int = 1440
    revision: int = 0
    next_run_at: Utc | None = None
    last_run_at: Utc | None = None
    last_status: str | None = None
    last_reason: str | None = None
    sample_count: int | None = None
    incumbent_mae: float | None = None
    candidate_mae: float | None = None
