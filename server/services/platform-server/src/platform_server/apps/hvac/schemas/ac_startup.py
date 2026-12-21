"""定义开机事件、抽取批次与人工排除相关的对外数据模型。"""

import uuid
from typing import Literal

from pydantic import Field

from platform_server.apps.hvac.schemas.ac_compliance import (
    EffectiveComplianceOut,
)
from platform_server.apps.hvac.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
    UtcIn,
)

MAX_EXCLUSION_REASON = 500  # 人工排除原因最大长度
MAX_FILTER_SERIALS = 32  # 单次筛选空调台数上限

Readings = dict[str, dict[str, float | None]]


class StartupEpisodeOut(OutputModel):
    """单次开机事件对外响应模型。"""

    started_at: Utc
    running_set: list[str]
    complied_at: Utc | None
    duration_minutes: int | None
    outcome: str
    readings: Readings
    idle_minutes: int | None
    is_excluded: bool
    exclusion_reason: str | None
    compliance: list[EffectiveComplianceOut] = Field(
        default_factory=list[EffectiveComplianceOut]
    )
    predicted_duration_minutes: float | None = None
    predicted_model_id: uuid.UUID | None = None
    predicted_model_version_id: uuid.UUID | None = None
    prediction_source: Literal["recorded", "backfilled"] | None = None


class StartupBatchOut(OutputModel):
    """开机事件抽取批次摘要响应模型。"""

    id: uuid.UUID
    status: str
    is_current: bool
    params_fingerprint: str
    logic_version: int
    window_start: Utc
    window_end: Utc
    shard_total: int
    shard_done: int
    episode_count: int
    unmatched_exclusion_count: int
    created_at: Utc
    updated_at: Utc


class CombinationCoverageOut(OutputModel):
    """运行组合在当前批次中的可用样本覆盖度模型。"""

    running_set: list[str]
    usable_count: int


class SourceRangeOut(OutputModel):
    """外部数据源可用观测时间范围模型。"""

    start: Utc
    end: Utc


class StartupSourceCheckOut(OutputModel):
    """房间内单台空调数据源绑定与观测范围检查结果模型。"""

    ac_unit_id: uuid.UUID
    serial: str
    status: Literal[
        "available",
        "missing_binding",
        "no_history",
        "unavailable",
        "not_checked",
    ]
    available_range: SourceRangeOut | None


class StartupBatchesOut(OutputModel):
    """房间开机事件批次列表页聚合响应模型。"""

    items: list[StartupBatchOut]
    current: StartupBatchOut | None
    coverage: list[CombinationCoverageOut]
    expected_fingerprint: str
    is_stale: bool
    source_range: SourceRangeOut | None
    source_checks: list[StartupSourceCheckOut] | None = None


class StartupRebuildIn(InputModel):
    """触发开机事件批次重算的请求模型。"""

    window_start: UtcIn | None = None
    window_end: UtcIn | None = None


class StartupRebuildOut(OutputModel):
    """重算任务入队结果响应模型。"""

    batch_id: uuid.UUID
    status: str
    shard_total: int
    window_start: Utc
    window_end: Utc
    is_clamped: bool


class StartupExclusionIn(InputModel):
    """人工排除开机事件的请求模型。"""

    reason: str = Field(min_length=1, max_length=MAX_EXCLUSION_REASON)


class StartupExclusionOut(OutputModel):
    """人工排除记录对外响应模型。"""

    started_at: Utc
    reason: str
    excluded_by: str
    created_at: Utc
