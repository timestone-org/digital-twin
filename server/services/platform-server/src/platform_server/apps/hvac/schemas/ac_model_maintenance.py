"""停机分析与空调自学习计划的对外形态。"""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import Field, field_validator

from platform_server.apps.hvac.schemas.ac_model import PredictReadingsIn
from platform_server.apps.hvac.schemas.common import (
    InputModel,
    Label,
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


# 给 SQL Server datetime 的下界及 RFC3339 上界留出回看、时区和预测跨度。
_MIN_TRIAL_YEAR = 1754
_MAX_TRIAL_YEAR = 9998


class ShutdownLossPredictIn(InputModel):
    """关机前运行组合与房间工况。省略读数时查关机时刻前的同步实测。"""

    running_set: list[Label] = Field(min_length=1, max_length=32)
    readings: dict[Label, PredictReadingsIn] | None = Field(
        default=None, max_length=1024
    )
    at: UtcIn | None = None
    lookback_days: int = Field(default=7, ge=1, le=14)

    @field_validator("at")
    @classmethod
    def supported_trial_at(cls, value: datetime | None) -> datetime | None:
        """验证取数窗口与推断时刻均能序列化。Args: value。"""
        if (
            value is not None
            and not _MIN_TRIAL_YEAR <= value.year <= _MAX_TRIAL_YEAR
        ):
            raise ValueError("关机时刻应在 1754 至 9998 年之间")
        return value

    @field_validator("running_set")
    @classmethod
    def unique_running_set(cls, value: list[str]) -> list[str]:
        """要求组合内序号各异。Args: value。"""
        if len(set(value)) != len(value):
            raise ValueError("运行组合不能重复指定机组")
        return sorted(value)


class ShutdownLossPredictOut(OutputModel):
    """关机到首次越界的分钟数以及预计失标时刻。"""

    status: Literal[
        "predicted",
        "workflow_unavailable",
        "insufficient_samples",
        "no_compliance",
        "incomplete_sources",
        "missing_readings",
    ]
    sample_count: int = Field(
        default=0, description="历史回退实际使用的完整失标样本数"
    )
    shutdown_at: Utc
    predicted_loss_minutes: float | None = None
    predicted_loss_at: Utc | None = None
    workflow_model_version_id: uuid.UUID | None = None
    is_trend_unavailable: bool = Field(
        default=False, description="已绑定的趋势版本缺少停前连续五分钟工况"
    )
