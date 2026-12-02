"""运行面的入参与出参。"""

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
    """发起一次运行。"""

    trigger: RunTrigger = "manual"
    #: 要不要把每个端口的**全量**结果写成 CSV 存下来。
    #: ⚠ 默认关是刻意的：默认开会让每一次运行都往对象存储写几十 MB，而绝大多数
    #: 运行只是在调参数（docs/MODELING_PLATFORM_DESIGN.md D12）
    is_keeping_frames: bool = False
    should_auto_publish: bool = Field(default=False, alias="auto_publish")


class RunDeployIn(InputModel):
    """发布本次训练模型，签名变化须明确确认。"""

    is_signature_change_confirmed: bool = False


class NodeRunSummaryOut(OutputModel):
    """一个节点在这次运行里的状态，**不含结果摘要**。

    ⚠ 列表接口不带摘要：一次运行的全部摘要合起来可以到 MB 级，而前端每秒轮询
    的正是这个接口。
    """

    node_id: str
    operator: str
    alias: str | None
    ordinal: int
    status: NodeRunStatus
    duration_ms: int | None
    has_preview: bool
    error_text: str | None


class NodeRunOut(NodeRunSummaryOut):
    """单个节点的详情，含结果摘要。按节点懒加载。"""

    preview: dict[str, Any] = Field(default_factory=dict[str, Any])
    is_preview_truncated: bool
    #: 留下了全量结果的那些端口。⚠ 只给端口名，不给对象键——键是服务端的事，
    #: 交出去等于把「猜一个别的键」这条路也一起交出去
    exported_ports: list[str] = Field(default_factory=list[str])
    #: 这一步在结果面上讲的那些块；`None` = 这次运行早于本次升级，或这一步没有
    #: 可讲的。⚠ 界面上退化成升级前的样子，不摆空态
    report: dict[str, Any] | None = None
    #: 这一步学到的参数（填充值、上下界、标准化统计量、类目清单、载荷）。
    #: ⚠ 只读出口：那一列独立成列是为了不让摘要预算削掉它，不是为了不让看
    #: （docs/MODELING_RESULT_VIEW_DESIGN.md §4.5）
    fitted: dict[str, Any] | None = None


class RunSummaryOut(OutputModel):
    """运行列表里的一条。"""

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
    #: 这次运行有没有留下全量结果。界面按它决定「下载」那个入口显不显示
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
    """运行详情：状态 + 节点清单 + 当时那份图。

    ⚠ 带的是**运行时冻结的快照**而不是流水线现在的图：不然历史运行的界面会
    显示当前的参数、配着当时的结果（docs/MODELING_DESIGN.md D6）。
    """

    graph: PipelineGraph
    computation_key: str = Field(default="", exclude_if=omit_canvas_field)
    nodes: list[NodeRunSummaryOut] = Field(
        default_factory=list[NodeRunSummaryOut]
    )
