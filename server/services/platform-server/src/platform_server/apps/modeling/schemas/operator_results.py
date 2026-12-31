"""用于逐步诊断的运行状态和受限聚合指标。"""

import uuid
from typing import Literal

from platform_server.apps.modeling.protocols import NodeRunStatus, RunStatus
from platform_server.apps.modeling.schemas.common import OutputModel

OperatorResultStatus = NodeRunStatus | Literal["unavailable"]
FailureCategory = Literal[
    "columns", "parameters", "samples", "inputs", "unknown"
]
MetricValue = int | float


class OperatorResultOut(OutputModel):
    """一次运行中的算子和对用户授权的聚合结果。"""

    node_id: str
    operator: str
    alias: str | None
    ordinal: int
    status: OperatorResultStatus
    duration_ms: int | None
    has_preview: bool
    is_preview_truncated: bool
    is_metrics_truncated: bool
    failure_category: FailureCategory | None
    evaluation_sample_key: str | None
    metrics: dict[str, MetricValue]


class RunOperatorResultsOut(OutputModel):
    """同一次运行的逐算子结果。"""

    run_id: uuid.UUID
    pipeline_id: uuid.UUID
    status: RunStatus
    row_count: int | None
    is_source_truncated: bool
    steps: list[OperatorResultOut]
