"""定义建模流水线查询、编辑、详情与图校验的请求和响应契约。"""

import uuid
from typing import Literal

from pydantic import ConfigDict, Field

from lib.web import MAX_PAGE
from platform_server.apps.modeling.canvas_protocol import omit_canvas_field
from platform_server.apps.modeling.protocols import ObservationKind
from platform_server.apps.modeling.schemas.common import (
    InputModel,
    Label,
    Note,
    OutputModel,
    PipelineCode,
    SearchText,
    Utc,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph


class PipelineListQuery(InputModel):
    """流水线列表查询与筛选条件。"""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    page: int = Field(default=1, ge=1, le=MAX_PAGE)
    size: int = Field(default=20, ge=1, le=200)
    q: SearchText = None
    should_include_instances: bool = Field(
        default=True, alias="include_instances"
    )
    hvac_room_id: uuid.UUID | None = None
    hvac_startup_room_id: uuid.UUID | None = None
    folder: Literal["hvac"] | None = None
    folder_id: uuid.UUID | Literal["root"] | None = None

    @property
    def offset(self) -> int:
        """计算当前页对应的查询偏移量。"""
        return (self.page - 1) * self.size


class PipelineCreateIn(InputModel):
    """新建流水线的请求契约。"""

    code: PipelineCode
    name: Label
    description: Note | None = None
    folder_id: uuid.UUID | None = None
    graph: PipelineGraph = PipelineGraph()


class PipelineUpdateIn(InputModel):
    """更新流水线信息与图定义的请求契约，不含不可变编码。"""

    name: Label | None = None
    description: Note | None = None
    graph: PipelineGraph | None = None
    expected_graph_revision: str | None = Field(
        default=None, min_length=64, max_length=64
    )


class PipelineSummaryOut(OutputModel):
    """流水线列表项摘要契约。"""

    id: uuid.UUID
    code: str
    name: str
    description: str | None
    folder_id: uuid.UUID | None = None
    node_count: int
    source_table_codes: list[str]
    created_by_name: str | None
    created_at: Utc
    updated_at: Utc


class PipelineOut(PipelineSummaryOut):
    """流水线详情及完整图定义契约。"""

    graph: PipelineGraph
    graph_revision: str = Field(default="", exclude_if=omit_canvas_field)
    computation_key: str = Field(default="", exclude_if=omit_canvas_field)


class GraphCheckIn(InputModel):
    """图校验请求契约，可指定待校验的临时图定义。"""

    graph: PipelineGraph | None = None


class GraphIssueOut(OutputModel):
    """单条图校验问题及界面定位标识。"""

    message: str
    node_id: str = ""
    edge_id: str = ""


class ObservationIssueOut(OutputModel):
    """单个观察节点的挂载校验问题。"""

    observation_id: str
    message: str


class ObservationColumnOut(OutputModel):
    """观察输出列的静态属性说明。"""

    key: str
    dtype: Literal["number", "bool", "string"] | None = None
    unit: str | None = None


class ObservationOutputOut(OutputModel):
    """观察输出帧的静态结构说明。"""

    columns: list[ObservationColumnOut] | None = None
    has_time_index: bool | None = None


class GraphCheckOut(OutputModel):
    """图校验结果及各节点静态推导信息。"""

    is_valid: bool
    computation_key: str = Field(default="", exclude_if=omit_canvas_field)
    issues: list[GraphIssueOut] = Field(default_factory=list[GraphIssueOut])
    known_columns: dict[str, list[str] | None] = Field(
        default_factory=dict[str, list[str] | None]
    )
    observation_issues: list[ObservationIssueOut] = Field(
        exclude_if=omit_canvas_field, default_factory=list[ObservationIssueOut]
    )
    observation_kinds: dict[str, dict[str, list[ObservationKind]]] = Field(
        exclude_if=omit_canvas_field,
        default_factory=dict[str, dict[str, list[ObservationKind]]],
    )
    observation_outputs: dict[str, dict[str, ObservationOutputOut]] = Field(
        exclude_if=omit_canvas_field,
        default_factory=dict[str, dict[str, ObservationOutputOut]],
    )
