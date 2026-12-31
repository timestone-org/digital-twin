"""定义建模运行发起、部署确认及运行结果查询的请求和响应契约。"""

import uuid
from typing import Any, Literal

from pydantic import Field

from platform_server.apps.modeling.canvas_protocol import omit_canvas_field
from platform_server.apps.modeling.protocols import (
    NodeRunStatus,
    RunStatus,
    RunTrigger,
)
from platform_server.apps.modeling.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph

PublicationStatus = Literal[
    "not_requested", "pending", "published", "failed", "skipped"
]


class RunStartIn(InputModel):
    """发起流水线运行的请求契约。"""

    trigger: RunTrigger = "manual"
    is_keeping_frames: bool = False
    should_auto_publish: bool = Field(default=False, alias="auto_publish")


class RunDeployIn(InputModel):
    """确认发布训练模型及签名变更的请求契约。"""

    is_signature_change_confirmed: bool = False


class NodeRunSummaryOut(OutputModel):
    """单次运行中节点执行状态摘要契约。"""

    node_id: str
    operator: str
    alias: str | None
    ordinal: int
    status: NodeRunStatus
    duration_ms: int | None
    has_preview: bool
    error_text: str | None


class NodeRunOut(NodeRunSummaryOut):
    """单个节点运行详情及结果摘要契约。"""

    preview: dict[str, Any] = Field(default_factory=dict[str, Any])
    is_preview_truncated: bool
    exported_ports: list[str] = Field(default_factory=list[str])
    report: dict[str, Any] | None = None
    fitted: dict[str, Any] | None = None


class RunSummaryOut(OutputModel):
    """运行列表项摘要契约。"""

    id: uuid.UUID
    pipeline_id: uuid.UUID
    pipeline_name: str | None = None
    pipeline_code: str | None = None
    status: RunStatus
    trigger: RunTrigger
    started_at: Utc | None
    finished_at: Utc | None
    duration_ms: int | None
    row_count: int | None
    is_source_truncated: bool
    is_keeping_frames: bool
    error_text: str | None
    created_by_name: str | None
    created_at: Utc
    instance_id: uuid.UUID | None = None
    published_version_id: uuid.UUID | None = None
    should_auto_publish: bool = Field(default=False, alias="auto_publish")
    publication_status: PublicationStatus = "not_requested"
    publication_error: str | None = None


class RunOut(RunSummaryOut):
    """单次运行详情、冻结图快照与节点列表契约。"""

    graph: PipelineGraph
    computation_key: str = Field(default="", exclude_if=omit_canvas_field)
    nodes: list[NodeRunSummaryOut] = Field(
        default_factory=list[NodeRunSummaryOut]
    )
