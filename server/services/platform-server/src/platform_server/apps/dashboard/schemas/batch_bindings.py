"""定义批量绑点规划/提交（DT-06）与全屏数据质量显示值报告（DT-12）契约。"""

from __future__ import annotations

import uuid
from typing import Any, Literal

from pydantic import Field, JsonValue, model_validator

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    OutputModel,
)
from platform_server.apps.dashboard.source_kinds import SourceKind

BatchBindingStatus = Literal[
    "unique_match",
    "conflict_existing",
    "ambiguous_candidates",
    "missing_candidate",
    "type_mismatch",
    "duplicate_target",
    "invalid_target",
]  # 批量绑点单行匹配与冲突状态

DataQualityState = Literal[
    "ok",
    "stale",
    "bad_quality",
    "no_sample",
    "static",
    "computed",
    "simulated",
    "unbound",
    "permission_denied",
    "invalid_source",
]  # 全屏数据质检单槽状态


class BindingCandidateIn(InputModel):
    """描述批量绑点待匹配的候选点位或台账列条目。"""

    node_key: str | None = Field(default=None, max_length=256)
    dataset_key: str | None = Field(default=None, max_length=256)
    entity_id: str | None = Field(default=None, max_length=128)
    entity_slot: str | None = Field(default=None, max_length=128)
    data_type: str | None = Field(default=None, max_length=32)
    unit: str | None = Field(default=None, max_length=32)


class BatchBindingTargetIn(InputModel):
    """定义单条待绑定的目标槽位及显式或按稳定身份匹配的来源。"""

    node_id: uuid.UUID
    field_key: str | None = Field(default=None, max_length=128)
    entity_id: str | None = Field(default=None, max_length=128)
    entity_slot: str | None = Field(default=None, max_length=128)
    source_kind: SourceKind = "opcua"
    node_key: str | None = Field(default=None, max_length=256)
    dataset_key: str | None = Field(default=None, max_length=256)
    static_value_json: JsonValue | None = None
    compute_json: dict[str, Any] | None = None
    detail_json: dict[str, Any] | None = None
    transform_json: dict[str, Any] | None = None
    expected_value_type: (
        Literal["number", "boolean", "string", "any"] | None
    ) = None

    @model_validator(mode="after")
    def _require_target_locator(self) -> BatchBindingTargetIn:
        """要求目标条目至少提供 field_key 或稳定实体标识。"""
        if not self.field_key and not self.entity_id:
            raise ValueError("必须提供 field_key 或 entity_id")
        return self


class CopyBindingsIn(InputModel):
    """定义按稳定身份跨节点复制绑定的参数。"""

    from_node_id: uuid.UUID
    to_node_id: uuid.UUID
    match_by: Literal["entity_id", "field_key"] = "entity_id"


class BatchBindingPlanIn(InputModel):
    """定义批量绑点预演规划入参，支持稳定身份匹配与复制绑定。"""

    items: list[BatchBindingTargetIn] = Field(
        default_factory=list[BatchBindingTargetIn], max_length=200
    )
    candidates: list[BindingCandidateIn] = Field(
        default_factory=list[BindingCandidateIn], max_length=500
    )
    copy_from: CopyBindingsIn | None = None
    should_overwrite: bool = Field(default=False, alias="overwrite")
    should_skip_existing: bool = Field(default=False, alias="skip_existing")


class BatchBindingApplyIn(BatchBindingPlanIn):
    """定义批量绑点原子提交入参，强制携带期望版本号。"""

    expected_version: int = Field(ge=1, le=2_147_483_647)


class BatchBindingRowOut(OutputModel):
    """描述单条批量绑点规划或提交的结果明细。"""

    index: int
    node_id: uuid.UUID
    field_key: str | None
    entity_id: str | None = None
    entity_slot: str | None = None
    status: BatchBindingStatus
    action: Literal["create", "update", "skip", "block"]
    source_kind: str
    resolved_node_key: str | None = None
    resolved_dataset_key: str | None = None
    existing_source_kind: str | None = None
    existing_target: str | None = None
    candidate_keys: list[str] = Field(default_factory=list[str])
    message: str


class BatchBindingPlanOut(OutputModel):
    """定义批量绑点预演差异与冲突汇总出参。"""

    dashboard_id: uuid.UUID
    current_version: int
    is_applicable: bool
    ready_count: int
    conflict_count: int
    error_count: int
    rows: list[BatchBindingRowOut]


class BatchBindingApplyOut(OutputModel):
    """定义批量绑点原子提交后的版本与写入汇总出参。"""

    dashboard_id: uuid.UUID
    saved_version: int
    created_count: int
    updated_count: int
    rows: list[BatchBindingRowOut]


class DataQualityIn(InputModel):
    """定义全屏数据质量与显示值对照入参。"""

    node_id: uuid.UUID | None = None
    entity_id: str | None = Field(default=None, max_length=128)
    sample_values: dict[str, JsonValue] = Field(
        default_factory=dict[str, JsonValue]
    )
    should_include_unbound: bool = Field(default=False, alias="include_unbound")
    now_ms: int | None = None


class DataQualityItemOut(OutputModel):
    """描述单个模块槽位从原始值、变换到最终显示值的完整质检条目。"""

    node_id: uuid.UUID
    module_type: str
    node_title: str
    entity_id: str | None = None
    entity_label: str | None = None
    field_key: str
    slot_label: str
    source_kind: str
    source_ref: str | None = None
    sample_source: str
    is_realtime: bool
    state: DataQualityState
    quality: str | None = None
    ts: str | None = None
    raw_value: JsonValue | None = None
    transformed_value: JsonValue | None = None
    transform_json: dict[str, Any] | None = None
    unit: str | None = None
    precision: int | None = None
    display_text: str | None = None


class DataQualitySummaryOut(OutputModel):
    """汇总整屏数据质检各状态槽位计数。"""

    total: int
    ok: int
    stale: int
    bad_quality: int
    no_sample: int
    static: int
    computed: int
    simulated: int
    unbound: int
    permission_denied: int
    invalid_source: int


class DataQualityOut(OutputModel):
    """定义全屏数据质量与最终显示值对照报告出参。"""

    dashboard_id: uuid.UUID
    row_version: int
    summary: DataQualitySummaryOut
    items: list[DataQualityItemOut]
