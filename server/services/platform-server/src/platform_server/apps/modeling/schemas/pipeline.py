"""流水线面的入参与出参。ORM 模型绝不直接返给 HTTP 层。"""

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
    """工作流列表的范围与筛选条件。"""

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
        """页码转换为查询偏移。"""
        return (self.page - 1) * self.size


class PipelineCreateIn(InputModel):
    """建一条流水线。图可以先留空，之后再存。"""

    code: PipelineCode
    name: Label
    description: Note | None = None
    folder_id: uuid.UUID | None = None
    graph: PipelineGraph = PipelineGraph()


class PipelineUpdateIn(InputModel):
    """整体保存一条流水线。

    ⚠ `code` 不在里面：它是导出 / 导入的对齐键，建后不可改。
    """

    name: Label | None = None
    description: Note | None = None
    graph: PipelineGraph | None = None
    expected_graph_revision: str | None = Field(
        default=None, min_length=64, max_length=64
    )


class PipelineSummaryOut(OutputModel):
    """列表页要的那几样，不带图。"""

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
    """详情，带整张图。"""

    graph: PipelineGraph
    graph_revision: str = Field(default="", exclude_if=omit_canvas_field)
    computation_key: str = Field(default="", exclude_if=omit_canvas_field)


class GraphCheckIn(InputModel):
    """校验**哪一张**图。

    ⚠ 给了 `graph` 就校验这一张（画布上那份还没保存的），不给才回退到库里那份：
    画布上边改边校验是这个端点存在的全部理由，只认库里那份的话，用户看到的
    永远是上一次保存时的问题（docs/MODELING_DESIGN.md §8.2）。
    """

    graph: PipelineGraph | None = None


class GraphIssueOut(OutputModel):
    """一条图校验问题。`node_id` / `edge_id` 给界面定位。"""

    message: str
    node_id: str = ""
    edge_id: str = ""


class ObservationIssueOut(OutputModel):
    """观察节点的挂载错误。"""

    observation_id: str
    message: str


class ObservationColumnOut(OutputModel):
    """某一路输出列能够静态证实的属性。"""

    key: str
    dtype: Literal["number", "bool", "string"] | None = None
    unit: str | None = None


class ObservationOutputOut(OutputModel):
    """输出帧的静态说明；未知索引和动态列保留为空。"""

    columns: list[ObservationColumnOut] | None = None
    has_time_index: bool | None = None


class GraphCheckOut(OutputModel):
    """一次图校验的结果。

    ⚠ 问题**逐条列出**而不是只报第一条：改完一条再跑一次才发现第二条，是最
    劝退的交互。
    """

    is_valid: bool
    computation_key: str = Field(default="", exclude_if=omit_canvas_field)
    issues: list[GraphIssueOut] = Field(default_factory=list[GraphIssueOut])
    #: `{节点 id: 这个节点输入上看得见的列}`；`null` = 静态推不出来，不收窄。
    #: ⚠ 前端的列选择器读它，不许自己再算一份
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
