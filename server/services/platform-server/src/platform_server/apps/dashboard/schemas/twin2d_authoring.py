"""定义 2D 内部图元自动对齐与样式治理（DT-09）及端口管道布线（DT-10）契约。"""

from __future__ import annotations

import uuid
from typing import Any, Literal

from pydantic import Field, model_validator

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    OutputModel,
)

Twin2dAlignAxis = Literal[
    "left",
    "right",
    "hcenter",
    "top",
    "bottom",
    "vcenter",
    "distribute_x",
    "distribute_y",
    "table_columns",
]  # 2D 内部图元对齐模式枚举

Twin2dStyleAction = Literal["clone", "export", "import"]  # 2D 样式管理动作
Twin2dConflictPolicy = Literal[
    "error", "skip", "rename", "overwrite"
]  # 样式导入或复制冲突处理策略
Twin2dPipeAction = Literal[
    "create", "update", "reroute", "inspect"
]  # 2D 管道布线操作枚举
_MIN_GROUP_TARGETS = 2  # 内部对齐分组最少图元或行数


class Twin2dAlignGroupIn(InputModel):
    """定义单组 2D 内部图元自动对齐规则，严禁硬编码业务设备编号。"""

    group_id: str = Field(min_length=1, max_length=64)
    axis: Twin2dAlignAxis
    prim_ids: list[str] = Field(default_factory=list[str], max_length=64)
    table_rows: list[list[str]] = Field(
        default_factory=list[list[str]], max_length=32
    )
    column_aligns: list[Literal["left", "center", "right"]] = Field(
        default_factory=list[Literal["left", "center", "right"]]
    )
    anchor_prim_id: str | None = Field(default=None, max_length=64)
    tolerance_px: float = Field(default=0.0, ge=0.0, le=50.0)
    gap_px: float | None = Field(default=None, ge=0.0, le=500.0)
    row_gap_px: float | None = Field(default=None, ge=0.0, le=200.0)

    @model_validator(mode="after")
    def _require_targets(self) -> Twin2dAlignGroupIn:
        """校验对齐分组目标图元数量是否满足所选模式要求。"""
        if self.axis == "table_columns":
            if len(self.table_rows) < _MIN_GROUP_TARGETS or any(
                not row for row in self.table_rows
            ):
                raise ValueError("table_columns 至少需要 2 行非空图元矩阵")
        elif len(self.prim_ids) < _MIN_GROUP_TARGETS:
            raise ValueError("普通对齐分组至少需要 2 个 prim_ids")
        return self


class Twin2dAlignIn(InputModel):
    """定义 2D 共享样式或单台设备覆盖的内部图元自动对齐入参。"""

    node_id: uuid.UUID
    scope: Literal["style", "node_override"] = "style"
    style_id: str | None = Field(default=None, max_length=64)
    entity_id: str | None = Field(default=None, max_length=64)
    groups: list[Twin2dAlignGroupIn] = Field(min_length=1, max_length=32)
    sample_texts: dict[str, str] = Field(default_factory=dict[str, str])
    is_dry_run: bool = Field(default=False, alias="dry_run")
    expected_version: int | None = Field(default=None, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def _validate_scope(self) -> Twin2dAlignIn:
        """校验作用域定位标识及非预演提交的版本号要求。"""
        if self.scope == "style" and not self.style_id:
            raise ValueError("scope='style' 必须提供 style_id")
        if self.scope == "node_override" and not self.entity_id:
            raise ValueError("scope='node_override' 必须提供 entity_id")
        if not self.is_dry_run and self.expected_version is None:
            raise ValueError("非预演提交必须提供 expected_version")
        return self


class Twin2dPrimAlignDeltaOut(OutputModel):
    """记录单个 2D 内部图元对齐前后的坐标变化与偏差。"""

    group_id: str
    prim_id: str
    before_left: float
    before_top: float
    after_left: float
    after_top: float
    deviation_px: float
    is_changed: bool


class Twin2dTextCheckOut(OutputModel):
    """记录样本文案（长数字/负数/占位符/状态）下的图元越界或重叠核查结果。"""

    prim_id: str
    sample_text: str
    estimated_width_px: float
    box_width_px: float
    is_overflow: bool
    overlapping_prim_ids: list[str]


class Twin2dAlignOut(OutputModel):
    """定义 2D 内部图元自动对齐的预演或提交结果出参。"""

    dashboard_id: uuid.UUID
    node_id: uuid.UUID
    scope: Literal["style", "node_override"]
    style_id: str
    entity_id: str | None = None
    current_version: int
    saved_version: int | None = None
    is_dry_run: bool
    affected_device_ids: list[str]
    changed_count: int
    deltas: list[Twin2dPrimAlignDeltaOut]
    text_checks: list[Twin2dTextCheckOut]
    warnings: list[str]


class Twin2dStyleManageIn(InputModel):
    """定义 2D 可复用样式的复制、导出与冲突感知导入入参。"""

    node_id: uuid.UUID
    action: Twin2dStyleAction
    source_style_id: str | None = Field(default=None, max_length=64)
    new_style_id: str | None = Field(default=None, max_length=64)
    new_style_name: str | None = Field(default=None, max_length=128)
    assign_to_entity_ids: list[str] = Field(
        default_factory=list[str], max_length=100
    )
    style_ids: list[str] = Field(default_factory=list[str], max_length=100)
    styles: list[dict[str, Any]] = Field(
        default_factory=list[dict[str, Any]], max_length=100
    )
    conflict_policy: Twin2dConflictPolicy = "error"
    is_dry_run: bool = Field(default=False, alias="dry_run")
    expected_version: int | None = Field(default=None, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def _validate_action(self) -> Twin2dStyleManageIn:
        """按样式动作校验必填参数与提交版本号约束。"""
        if self.action == "clone" and (
            not self.source_style_id or not self.new_style_id
        ):
            raise ValueError(
                "clone 动作必须提供 source_style_id 与 new_style_id"
            )
        if self.action == "import" and not self.styles:
            raise ValueError("import 动作必须提供非空 styles 列表")
        if (
            self.action != "export"
            and not self.is_dry_run
            and self.expected_version is None
        ):
            raise ValueError("非预演写操作必须提供 expected_version")
        return self


class Twin2dStyleConflictOut(OutputModel):
    """记录样式复制或导入时检测到的标识或名称冲突明细。"""

    incoming_id: str
    incoming_name: str
    conflict_kind: Literal["id_conflict", "name_conflict"]
    existing_style_id: str
    resolution: Literal["error", "skipped", "renamed", "overwritten"]
    resolved_id: str | None = None
    resolved_name: str | None = None
    message: str


class Twin2dStyleManageOut(OutputModel):
    """定义 2D 样式复制、导出与导入结果出参。"""

    dashboard_id: uuid.UUID
    node_id: uuid.UUID
    action: Twin2dStyleAction
    current_version: int
    saved_version: int | None = None
    is_dry_run: bool
    affected_style_ids: list[str]
    reassigned_entity_ids: list[str]
    conflicts: list[Twin2dStyleConflictOut]
    exported_bundle: dict[str, Any] | None = None
    warnings: list[str]


class Twin2dWaypointIn(InputModel):
    """表示单个管道途经点坐标，可选固定标记以在自动重布线时保留。"""

    pos_x: float = Field(alias="x")
    pos_y: float = Field(alias="y")
    is_pinned: bool = Field(default=True, alias="pinned")


class Twin2dPipeIn(InputModel):
    """定义 2D 端口管道创建、修改、自动避障重布线与诊断检查入参。"""

    node_id: uuid.UUID
    action: Twin2dPipeAction
    edge_id: str | None = Field(default=None, max_length=64)
    edge_ids: list[str] = Field(default_factory=list[str], max_length=200)
    moved_entity_ids: list[str] = Field(
        default_factory=list[str], max_length=100
    )
    from_entity_id: str | None = Field(default=None, max_length=64)
    from_port_id: str | None = Field(default=None, max_length=64)
    to_entity_id: str | None = Field(default=None, max_length=64)
    to_port_id: str | None = Field(default=None, max_length=64)
    style_id: str | None = Field(default=None, max_length=64)
    route: Literal["straight", "ortho", "curve"] | None = None
    accent: str | None = Field(default=None, max_length=64)
    label: str | None = Field(default=None, max_length=128)
    pinned_waypoints: list[Twin2dWaypointIn] | None = None
    clearance_px: float = Field(default=12.0, ge=2.0, le=100.0)
    should_auto_route: bool = Field(default=True, alias="auto_route")
    is_dry_run: bool = Field(default=False, alias="dry_run")
    expected_version: int | None = Field(default=None, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def _validate_pipe_action(self) -> Twin2dPipeIn:
        """按管道操作动作校验必填端点与提交版本号。"""
        if self.action == "create" and not (
            self.from_entity_id
            and self.from_port_id
            and self.to_entity_id
            and self.to_port_id
        ):
            raise ValueError("create 必须提供 from/to 的 entity_id 与 port_id")
        if self.action == "update" and not self.edge_id:
            raise ValueError("update 必须提供 edge_id")
        if (
            self.action != "inspect"
            and not self.is_dry_run
            and self.expected_version is None
        ):
            raise ValueError("非预演写操作必须提供 expected_version")
        return self


class Twin2dPipeIssueOut(OutputModel):
    """描述单条管道诊断发现的穿障、悬空引用、无路或越界问题。"""

    edge_id: str
    level: Literal["error", "warn"]
    code: Literal[
        "dangling_node",
        "dangling_port",
        "obstacle_crossing",
        "unroutable",
        "waypoint_out_of_canvas",
    ]
    obstacle_entity_ids: list[str] = Field(default_factory=list[str])
    message: str


class Twin2dPipeDiffOut(OutputModel):
    """描述单条管道调整前后的端点、固定途经点与路线预览差异。"""

    edge_id: str
    from_entity_id: str
    from_port_id: str
    to_entity_id: str
    to_port_id: str
    before_waypoints: list[dict[str, float]]
    after_waypoints: list[dict[str, float]]
    preserved_pinned_count: int
    is_routable: bool
    is_changed: bool


class Twin2dPipeOut(OutputModel):
    """定义 2D 管道连接、避障自动布线与诊断结果出参。"""

    dashboard_id: uuid.UUID
    node_id: uuid.UUID
    action: Twin2dPipeAction
    current_version: int
    saved_version: int | None = None
    is_dry_run: bool
    created_edge_id: str | None = None
    changed_edge_count: int
    route_diffs: list[Twin2dPipeDiffOut]
    issues: list[Twin2dPipeIssueOut]
    warnings: list[str]
