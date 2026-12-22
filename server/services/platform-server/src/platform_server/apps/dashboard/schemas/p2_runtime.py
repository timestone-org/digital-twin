"""定义 P2 运行态核验、交互验证、快照差异对比与草稿桥接契约模型。"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue

from platform_server.apps.dashboard.schemas.snapshot import CandidateCheckIn

InteractionStepAction = Literal[
    "click_node",
    "select_value",
    "press_escape",
    "close_modal",
    "external_url",
    "write_point",
    "mutate_business",
]
InteractionStepStatus = Literal[
    "ok",
    "no_rule",
    "blocked",
    "target_unpublished",
    "target_missing",
]
LiveRefreshState = Literal[
    "fresh",
    "stale",
    "disconnected",
    "waiting",
    "error",
    "static",
    "computed",
    "unbound",
    "permission_denied",
]
LiveProvenance = Literal[
    "live_snapshot",
    "dataset_latest",
    "static",
    "computed",
    "unbound",
]
DraftBridgeScope = Literal["read_only", "propose_patches"]


class InteractionStepIn(BaseModel):
    """描述隔离交互验证中的单个只读或待拦截步骤。"""

    model_config = ConfigDict(extra="forbid")

    action: InteractionStepAction
    node_id: uuid.UUID | None = None
    value: str | None = Field(default=None, max_length=200)
    url: str | None = Field(default=None, max_length=500)


class VerifyInteractionsIn(BaseModel):
    """隔离环境下按步骤验证联动交互的请求载荷。"""

    model_config = ConfigDict(extra="forbid")

    steps: list[InteractionStepIn] = Field(min_length=1, max_length=50)
    candidate: CandidateCheckIn | None = None


class ActiveModalOut(BaseModel):
    """描述交互后当前打开的弹窗状态。"""

    node_id: str
    title: str


class InteractionNavOutcomeOut(BaseModel):
    """描述跨屏跳转交互的目标检查结果。"""

    target_handle: str
    target_dashboard_id: uuid.UUID | None = None
    is_published: bool = False
    is_allowed: bool = False
    reason: str = ""


class InteractionStepOut(BaseModel):
    """描述单步交互执行后的状态迁移、跳转与隔离拦截结果。"""

    step_index: int
    action: InteractionStepAction
    node_id: str | None = None
    status: InteractionStepStatus
    matched_rule_ids: list[str] = Field(default_factory=list)
    active_modal: ActiveModalOut | None = None
    visibility_changes: dict[str, bool] = Field(default_factory=dict)
    active_tab_value: str | None = None
    navigation: InteractionNavOutcomeOut | None = None
    blocked_reason: str | None = None
    is_restored_to_initial: bool = False


class InteractionVerifyOut(BaseModel):
    """隔离环境下分步交互验证的汇总出参。"""

    dashboard_id: uuid.UUID
    document_source: Literal["saved_document", "candidate_in_memory"]
    base_version: int
    is_isolated: bool = True
    is_all_passed: bool
    is_restored_to_initial: bool
    blocked_count: int
    steps: list[InteractionStepOut] = Field(
        default_factory=list[InteractionStepOut]
    )
    warnings: list[str] = Field(default_factory=list)


class LiveRuntimeIn(BaseModel):
    """授权只读实时运行态检查请求载荷。"""

    model_config = ConfigDict(extra="forbid")

    node_ids: list[uuid.UUID] | None = Field(default=None, max_length=200)
    recheck_delay_ms: int = Field(default=0, ge=0, le=1000)


class LiveSourceStatusOut(BaseModel):
    """单个关联采集数据源的运行态与在线情况。"""

    source_id: uuid.UUID
    state: str
    is_online: bool
    is_disconnected: bool
    point_count: int
    leader_instance: str | None = None
    error_category: str | None = None
    error_detail: str | None = None
    updated_at: datetime | None = None


class LiveRuntimeItemOut(BaseModel):
    """单条绑定槽在真实运行通道上的只读检查结果。"""

    node_id: uuid.UUID
    module_type: str
    field_key: str
    source_kind: str
    source_ref: str | None = None
    data_provenance: LiveProvenance
    is_simulated: bool = False
    has_first_frame: bool
    refresh_state: LiveRefreshState
    quality: str | None = None
    sample_ts: str | None = None
    value: JsonValue | None = None
    is_stale: bool = False
    is_disconnected: bool = False
    stale_reason: str | None = None
    source_state: str | None = None
    has_recovered_after_recheck: bool = False


class LiveRuntimeSummaryOut(BaseModel):
    """整屏实时运行态检查的分类计数摘要。"""

    total: int
    fresh: int
    stale: int
    disconnected: int
    waiting: int
    error: int
    static: int
    computed: int
    unbound: int
    permission_denied: int


class LiveRuntimeOut(BaseModel):
    """授权只读实时运行态检查的完整响应，与隔离预览严格分离。"""

    dashboard_id: uuid.UUID
    document_source: Literal["saved_document"] = "saved_document"
    base_version: int
    channel_mode: Literal["live_readonly"] = "live_readonly"
    is_simulated: bool = False
    checked_at: datetime
    has_rechecked: bool = False
    summary: LiveRuntimeSummaryOut
    sources: list[LiveSourceStatusOut] = Field(
        default_factory=list[LiveSourceStatusOut]
    )
    items: list[LiveRuntimeItemOut] = Field(
        default_factory=list[LiveRuntimeItemOut]
    )


class SnapshotCompareIn(BaseModel):
    """历史快照之间或快照与当前版本之间差异对比的请求载荷。"""

    model_config = ConfigDict(extra="forbid")

    base_snapshot_id: uuid.UUID | None = None
    target_snapshot_id: uuid.UUID | None = None


class SnapshotNodeDiffOut(BaseModel):
    """单个大屏节点在两版间的几何与配置语义差异。"""

    node_id: str
    client_key: str | None = None
    module_type: str
    change_kind: Literal["added", "removed", "modified"]
    changed_fields: list[str] = Field(default_factory=list)
    changed_config_paths: list[str] = Field(default_factory=list)
    before_geometry: dict[str, int] | None = None
    after_geometry: dict[str, int] | None = None


class SnapshotBindingDiffOut(BaseModel):
    """单个节点绑定槽在两版间的来源与变换差异。"""

    node_id: str
    field_key: str
    change_kind: Literal["added", "removed", "modified"]
    before_source_kind: str | None = None
    after_source_kind: str | None = None
    before_target: str | None = None
    after_target: str | None = None
    changed_fields: list[str] = Field(default_factory=list)


class SnapshotInteractionDiffOut(BaseModel):
    """单条联动规则在两版间的增删改差异。"""

    rule_id: str
    change_kind: Literal["added", "removed", "modified"]
    before_action_type: str | None = None
    after_action_type: str | None = None


class SnapshotCompareOut(BaseModel):
    """两版大屏文档的稳定标识语义差异汇总。"""

    dashboard_id: uuid.UUID
    document_source: Literal["saved_document"] = "saved_document"
    base_label: str
    base_version: int
    is_base_restorable: bool
    target_label: str
    target_version: int
    is_target_restorable: bool
    is_identical: bool
    change_scopes: list[str] = Field(default_factory=list)
    metadata_changed_fields: list[str] = Field(default_factory=list)
    theme_changed_keys: list[str] = Field(default_factory=list)
    chrome_changed_keys: list[str] = Field(default_factory=list)
    node_diffs: list[SnapshotNodeDiffOut] = Field(
        default_factory=list[SnapshotNodeDiffOut]
    )
    binding_diffs: list[SnapshotBindingDiffOut] = Field(
        default_factory=list[SnapshotBindingDiffOut]
    )
    interaction_diffs: list[SnapshotInteractionDiffOut] = Field(
        default_factory=list[SnapshotInteractionDiffOut]
    )


class DraftBridgeOpenIn(BaseModel):
    """显式授权开启当前标签页草稿桥接的请求载荷（ADR-0023）。"""

    model_config = ConfigDict(extra="forbid")

    tab_id: str = Field(min_length=1, max_length=128)
    base_version: int = Field(ge=1)
    ttl_seconds: int = Field(default=300, ge=30, le=900)
    scope: DraftBridgeScope = "read_only"
    selected_node_ids: list[str] = Field(default_factory=list, max_length=200)
    is_dirty: bool = False
    undo_depth: int = Field(default=0, ge=0, le=500)
    redo_depth: int = Field(default=0, ge=0, le=500)
    draft_document: dict[str, JsonValue] = Field(default_factory=dict)


class DraftBridgeSyncIn(BaseModel):
    """浏览器活动标签页同步草稿桥接状态的请求载荷。"""

    model_config = ConfigDict(extra="forbid")

    tab_id: str = Field(min_length=1, max_length=128)
    base_version: int = Field(ge=1)
    selected_node_ids: list[str] = Field(default_factory=list, max_length=200)
    is_dirty: bool = False
    undo_depth: int = Field(default=0, ge=0, le=500)
    redo_depth: int = Field(default=0, ge=0, le=500)
    draft_document: dict[str, JsonValue] = Field(default_factory=dict)


class DraftBridgeOut(BaseModel):
    """受控草稿桥接会话的完整状态响应，严禁自动落库。"""

    bridge_id: uuid.UUID
    dashboard_id: uuid.UUID
    document_source: Literal["browser_draft_bridge"] = "browser_draft_bridge"
    owner_id: uuid.UUID
    tab_id: str
    scope: DraftBridgeScope
    base_version: int
    saved_version: int
    has_concurrent_save_conflict: bool
    revision: int
    is_dirty: bool
    undo_depth: int
    redo_depth: int
    selected_node_ids: list[str] = Field(default_factory=list)
    draft_document: dict[str, JsonValue] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime
    expires_at: datetime


class DraftBridgeRevokeOut(BaseModel):
    """草稿桥接授权撤销回执。"""

    bridge_id: uuid.UUID
    dashboard_id: uuid.UUID
    is_revoked: bool
