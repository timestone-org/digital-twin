"""定义大屏版本快照、回滚与统一候选修改检查的请求及响应模型。"""

import uuid
from typing import Any, Literal

from pydantic import Field, model_validator

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)
from platform_server.apps.dashboard.schemas.dashboard import (
    MAX_DESIGN_EXTENT_PX,
    MAX_NODES_PER_DASHBOARD,
    MIN_DESIGN_EXTENT_PX,
    DashboardOut,
)
from platform_server.apps.dashboard.schemas.node import LayoutNodeIn
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit

SnapshotSourceAction = Literal[
    "manual",
    "pre_edit",
    "pre_layout",
    "pre_update",
    "pre_node_update",
    "pre_restore",
]  # 快照来源动作字面量联合类型

CandidateIssueSeverity = Literal["blocking", "warning"]  # 候选问题严重级别


class SnapshotCreateIn(InputModel):
    """定义手动创建大屏可恢复快照的请求参数。"""

    label: str | None = Field(default=None, max_length=200)


class SnapshotRestoreIn(InputModel):
    """定义从指定快照恢复大屏的请求参数。"""

    expected_version: int = Field(
        ge=1,
        le=2_147_483_647,
        description="必须与当前大屏版本号一致，遇他人后续编辑返回 409 冲突",
    )
    label: str | None = Field(
        default=None,
        max_length=200,
        description="可选：恢复前自动留存安全快照的备注标签",
    )


class SnapshotSummaryOut(OutputModel):
    """定义大屏快照列表项摘要出参。"""

    id: uuid.UUID
    dashboard_id: uuid.UUID
    row_version: int
    schema_version: int
    source_action: SnapshotSourceAction
    label: str | None
    created_by: uuid.UUID | None
    node_count: int
    binding_count: int
    created_at: Utc


class SnapshotDetailOut(SnapshotSummaryOut):
    """定义大屏快照完整详情出参，不含公开票据与任何凭据。"""

    document_json: dict[str, Any]


class SnapshotListOut(OutputModel):
    """定义大屏快照游标分页列表出参。"""

    items: list[SnapshotSummaryOut]
    next_cursor: uuid.UUID | None = None
    has_more: bool = False


class SnapshotRestoreOut(OutputModel):
    """定义从快照恢复大屏后的回执与最新完整大屏状态。"""

    restored_from_snapshot_id: uuid.UUID
    restored_from_version: int
    pre_restore_snapshot_id: uuid.UUID
    saved_version: int
    dashboard: DashboardOut


class CandidateDashboardPatch(InputModel):
    """定义候选修改中大屏元数据、主题与联动规则的可选补丁。"""

    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1024)
    design_width: int | None = Field(
        default=None, ge=MIN_DESIGN_EXTENT_PX, le=MAX_DESIGN_EXTENT_PX
    )
    design_height: int | None = Field(
        default=None, ge=MIN_DESIGN_EXTENT_PX, le=MAX_DESIGN_EXTENT_PX
    )
    theme_json: dict[str, Any] | None = None
    chrome_json: dict[str, Any] | None = None
    schema_version: int | None = Field(default=None, ge=1, le=2_147_483_647)


class CandidateCheckIn(InputModel):
    """定义统一候选修改检查入参，支持局部编辑、整树替换与元数据补丁。"""

    expected_version: int | None = Field(default=None, ge=1, le=2_147_483_647)
    edits: list[NodeEdit] = Field(default_factory=list[NodeEdit], max_length=50)
    nodes: list[LayoutNodeIn] | None = Field(
        default=None, max_length=MAX_NODES_PER_DASHBOARD
    )
    dashboard: CandidateDashboardPatch | None = None

    @model_validator(mode="after")
    def _ensure_not_conflicting_modes(self) -> "CandidateCheckIn":
        """禁止同时传入局部节点补丁与整树节点替换列表。"""
        if self.edits and self.nodes is not None:
            raise ValueError("edits 与 nodes 不可同时传入，请二选一")
        return self


class CandidateIssueOut(OutputModel):
    """定义候选检查发现的单条阻断项或提示项。"""

    severity: CandidateIssueSeverity
    field: str
    code: str
    message: str


class CandidateChangeSummaryOut(OutputModel):
    """汇总候选修改对节点、绑定与大屏元数据的增删改集合。"""

    added_node_ids: list[str]
    removed_node_ids: list[str]
    updated_node_ids: list[str]
    added_binding_keys: list[str]
    removed_binding_keys: list[str]
    updated_binding_keys: list[str]
    metadata_fields: list[str]


class CandidateInteractionRefOut(OutputModel):
    """记录候选联动规则中的节点与跨屏跳转引用核对结果。"""

    rule_index: int
    action_type: str
    source_node_id: str | None = None
    target_node_ids: list[str] = Field(default_factory=list[str])
    target_dashboard_ids: list[str] = Field(default_factory=list[str])


class CandidateCheckOut(OutputModel):
    """定义统一候选修改检查的完整结果报告。"""

    dashboard_id: uuid.UUID
    current_version: int
    expected_version: int | None
    is_ready: bool
    blocking_issues: list[CandidateIssueOut]
    warnings: list[CandidateIssueOut]
    changes: CandidateChangeSummaryOut
    binding_remaps: list[dict[str, object]]
    style_impacts: list[dict[str, object]]
    interaction_refs: list[CandidateInteractionRefOut]
