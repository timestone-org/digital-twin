"""定义 3D 孪生实体局部查询、编辑与语义诊断的请求与响应模型（DT-15）。"""

from __future__ import annotations

import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue

Twin3dSection = Literal[
    "model",
    "viewpoints",
    "roam",
    "parts",
    "cameras",
    "anchors",
    "panels",
    "arrows",
    "flows",
    "variables",
    "animations",
]
Twin3dEntitySection = Literal[
    "parts",
    "cameras",
    "anchors",
    "panels",
    "arrows",
    "flows",
    "variables",
    "animations",
]
Twin3dOpAction = Literal[
    "add_entity",
    "update_entity",
    "delete_entity",
    "reorder_entities",
    "patch_singleton",
]


class Twin3dInspectIn(BaseModel):
    """按节或实体标识局部查询 3D 孪生配置与诊断信息的请求载荷。"""

    model_config = ConfigDict(extra="forbid")

    node_id: uuid.UUID
    section: Twin3dSection | None = None
    entity_id: str | None = Field(default=None, min_length=1, max_length=128)
    folder_id: str | None = Field(default=None, min_length=1, max_length=128)
    should_include_issues: bool = True
    should_include_binding_rows: bool = True


class Twin3dEntitySummaryOut(BaseModel):
    """单个 3D 实体的紧凑摘要信息。"""

    section: Twin3dEntitySection
    entity_id: str
    name: str
    folder_id: str | None = None


class Twin3dIssueOut(BaseModel):
    """3D 孪生子文档的语义完整性诊断问题。"""

    kind: str
    entity_id: str
    path: str
    detail: str


class Twin3dBindingRowOut(BaseModel):
    """3D 孪生受管数组槽的一条有序绑定行描述。"""

    slot_key: str
    index: int
    field_key: str
    entity_id: str
    label: str


class Twin3dInspectOut(BaseModel):
    """3D 孪生实体局部查询与语义诊断响应。"""

    dashboard_id: uuid.UUID
    node_id: uuid.UUID
    document_source: Literal["saved_document"] = "saved_document"
    base_version: int
    section: Twin3dSection | None = None
    entity_id: str | None = None
    section_counts: dict[str, int] = Field(default_factory=dict)
    entities: list[Twin3dEntitySummaryOut] = Field(
        default_factory=list[Twin3dEntitySummaryOut]
    )
    detail: JsonValue | None = None
    issues: list[Twin3dIssueOut] = Field(default_factory=list[Twin3dIssueOut])
    binding_rows: list[Twin3dBindingRowOut] = Field(
        default_factory=list[Twin3dBindingRowOut]
    )


class Twin3dOpIn(BaseModel):
    """单条 3D 孪生局部实体修改指令。"""

    model_config = ConfigDict(extra="forbid")

    action: Twin3dOpAction
    section: Twin3dSection
    entity_id: str | None = Field(default=None, min_length=1, max_length=128)
    payload: dict[str, JsonValue] = Field(default_factory=dict)
    ordered_ids: list[str] | None = Field(default=None, max_length=500)


class Twin3dOpsIn(BaseModel):
    """批量执行 3D 孪生实体局部修改的请求载荷。"""

    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=1)
    node_id: uuid.UUID
    ops: list[Twin3dOpIn] = Field(min_length=1, max_length=100)
    is_dry_run: bool = False


class Twin3dRemapOut(BaseModel):
    """3D 实体局部修改触发的受管绑定迁移明细。"""

    binding_id: str
    kind: Literal["field_key", "compute_input"]
    before_field_key: str
    after_field_key: str
    entity_id: str
    label: str


class Twin3dOpsOut(BaseModel):
    """3D 孪生实体局部修改的结果、绑定迁移与最新诊断。"""

    dashboard_id: uuid.UUID
    node_id: uuid.UUID
    current_version: int
    saved_version: int | None = None
    is_dry_run: bool
    applied_op_count: int
    binding_remaps: list[Twin3dRemapOut] = Field(
        default_factory=list[Twin3dRemapOut]
    )
    issues: list[Twin3dIssueOut] = Field(default_factory=list[Twin3dIssueOut])
    binding_rows: list[Twin3dBindingRowOut] = Field(
        default_factory=list[Twin3dBindingRowOut]
    )
    warnings: list[str] = Field(default_factory=list)
