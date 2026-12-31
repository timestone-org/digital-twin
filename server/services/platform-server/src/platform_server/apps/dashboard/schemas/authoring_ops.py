"""定义大屏画布排版（DT-07）、节点克隆与配置行安全增删（DT-08）契约。"""

from __future__ import annotations

import uuid
from typing import Any, Literal

from pydantic import Field, model_validator

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    OutputModel,
)

ArrangeOperation = Literal[
    "align_left",
    "align_right",
    "align_top",
    "align_bottom",
    "align_hcenter",
    "align_vcenter",
    "distribute_x",
    "distribute_y",
    "match_width",
    "match_height",
    "match_both",
    "tidy",
    "bring_to_front",
    "send_to_back",
    "bring_forward",
    "send_backward",
]  # 支持的画布排版动作枚举

CloneMode = Literal[
    "style_only",
    "with_bindings",
    "subtree",
]  # 节点复制模式枚举


class ArrangeNodesIn(InputModel):
    """定义画布排版操作入参，支持对齐、分布、同尺寸、整理、层序与预演。"""

    operation: ArrangeOperation
    node_ids: list[uuid.UUID] = Field(
        default_factory=list[uuid.UUID], max_length=200
    )
    exclude_node_ids: list[uuid.UUID] = Field(
        default_factory=list[uuid.UUID], max_length=200
    )
    anchor_node_id: uuid.UUID | None = None
    parent_id: uuid.UUID | None = None
    gap: int | None = Field(default=None, ge=0, le=2000)
    step_x: int = Field(default=16, ge=1, le=500)
    step_y: int = Field(default=16, ge=1, le=500)
    should_clamp_to_bounds: bool = Field(default=False, alias="clamp_to_bounds")
    is_dry_run: bool = Field(default=False, alias="dry_run")
    expected_version: int | None = Field(default=None, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def _require_version_when_committing(self) -> ArrangeNodesIn:
        """非预演提交时要求显式提供期望版本号。"""
        if not self.is_dry_run and self.expected_version is None:
            raise ValueError("非预演提交必须提供 expected_version")
        return self


class ArrangeGeometryDeltaOut(OutputModel):
    """描述单个节点在排版前后的几何与层级变化及越界标记。"""

    node_id: uuid.UUID
    parent_id: uuid.UUID | None = None
    before_x: int
    before_y: int
    before_w: int
    before_h: int
    before_z_index: int
    after_x: int
    after_y: int
    after_w: int
    after_h: int
    after_z_index: int
    is_changed: bool
    is_out_of_bounds: bool


class ArrangeNodesOut(OutputModel):
    """定义画布排版预演或提交结果出参。"""

    dashboard_id: uuid.UUID
    current_version: int
    saved_version: int | None = None
    is_dry_run: bool
    operation: str
    parent_id: uuid.UUID | None = None
    bounds_width: int
    bounds_height: int
    changed_count: int
    out_of_bounds_node_ids: list[uuid.UUID]
    warnings: list[str]
    deltas: list[ArrangeGeometryDeltaOut]


class CloneNodesIn(InputModel):
    """定义样式复制、含绑定复制或容器子树复制入参。"""

    mode: CloneMode
    source_node_ids: list[uuid.UUID] = Field(min_length=1, max_length=100)
    target_node_ids: list[uuid.UUID] = Field(
        default_factory=list[uuid.UUID], max_length=100
    )
    target_parent_id: uuid.UUID | None = None
    offset_x: int = Field(default=16, ge=-4000, le=4000)
    offset_y: int = Field(default=16, ge=-4000, le=4000)
    should_copy_bindings: bool = Field(default=True, alias="copy_bindings")
    is_dry_run: bool = Field(default=False, alias="dry_run")
    expected_version: int | None = Field(default=None, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def _validate_clone_inputs(self) -> CloneNodesIn:
        """校验不同复制模式的必填参数与提交版本号约束。"""
        if self.mode == "style_only":
            if len(self.source_node_ids) != 1:
                raise ValueError("style_only 模式仅支持单个 source_node_ids")
            if not self.target_node_ids:
                raise ValueError("style_only 模式必须提供 target_node_ids")
        if not self.is_dry_run and self.expected_version is None:
            raise ValueError("非预演提交必须提供 expected_version")
        return self


class CloneNodeMappingOut(OutputModel):
    """记录单个源节点到克隆新节点的映射关系。"""

    source_node_id: uuid.UUID
    cloned_node_id: uuid.UUID
    parent_id: uuid.UUID | None = None
    module_type: str
    copied_binding_count: int = 0


class CloneExternalRefOut(OutputModel):
    """记录跨越克隆边界而未自动改写的联动规则引用。"""

    rule_id: str | None = None
    direction: Literal["outgoing", "incoming"]
    source_node_id: str
    target_node_ids: list[str]
    message: str


class CloneNodesOut(OutputModel):
    """定义节点克隆或样式复制的预演与提交结果出参。"""

    dashboard_id: uuid.UUID
    mode: CloneMode
    current_version: int
    saved_version: int | None = None
    is_dry_run: bool
    node_mappings: list[CloneNodeMappingOut]
    updated_target_ids: list[uuid.UUID]
    copied_style_keys: list[str]
    skipped_style_keys: list[str]
    cloned_interaction_count: int
    external_references: list[CloneExternalRefOut]
    warnings: list[str]


class MutateConfigRowsIn(InputModel):
    """定义数组配置行或 2D 实体集合行的安全增删入参。"""

    node_id: uuid.UUID
    field_key: str = Field(min_length=1, max_length=128)
    action: Literal["add", "remove"]
    values: dict[str, Any] = Field(default_factory=dict[str, Any])
    insert_index: int | None = Field(default=None, ge=0, le=500)
    remove_index: int | None = Field(default=None, ge=0, le=500)
    entity_id: str | None = Field(default=None, max_length=128)
    should_confirm_binding_impact: bool = Field(
        default=False, alias="confirm_binding_impact"
    )
    is_dry_run: bool = Field(default=False, alias="dry_run")
    expected_version: int | None = Field(default=None, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def _validate_mutation(self) -> MutateConfigRowsIn:
        """校验删除定位参数与提交版本号要求。"""
        if (
            self.action == "remove"
            and self.remove_index is None
            and not self.entity_id
        ):
            raise ValueError("remove 操作必须提供 remove_index 或 entity_id")
        if not self.is_dry_run and self.expected_version is None:
            raise ValueError("非预演提交必须提供 expected_version")
        return self


class ConfigRowBindingImpactOut(OutputModel):
    """描述增删配置行对既有绑定槽位的影响明细。"""

    binding_id: uuid.UUID
    field_key: str
    impact: Literal["dropped", "reindexed"]
    new_field_key: str | None = None
    message: str


class MutateConfigRowsOut(OutputModel):
    """定义配置行安全增删的预演与提交结果出参。"""

    dashboard_id: uuid.UUID
    node_id: uuid.UUID
    field_key: str
    action: Literal["add", "remove"]
    current_version: int
    saved_version: int | None = None
    is_dry_run: bool
    is_requires_confirmation: bool
    row_count_before: int
    row_count_after: int
    affected_index: int
    affected_bindings: list[ConfigRowBindingImpactOut]
    warnings: list[str]
