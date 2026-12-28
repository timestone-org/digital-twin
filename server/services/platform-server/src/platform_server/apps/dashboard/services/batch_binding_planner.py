"""提供大屏批量绑点稳定身份匹配、候选过滤与逐行冲突判定引擎（DT-06）。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, cast

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from platform_server.apps.collect.services.point_catalog import PointSpec
from platform_server.apps.dashboard.models import (
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.batch_bindings import (
    BatchBindingRowOut,
    BatchBindingStatus,
    BatchBindingTargetIn,
    BindingCandidateIn,
    CopyBindingsIn,
)
from platform_server.apps.dashboard.services.binding_rows import (
    EntitySlotRow,
    resolve_twin2d_binding_rows,
    resolve_twin3d_binding_rows,
)
from platform_server.apps.dashboard.services.state import DashboardState
from platform_server.apps.dataset.services import record_read

_NUMERIC_TYPES = frozenset(  # 数值兼容采集数据类型
    {"float", "float32", "float64", "double", "int", "int16", "int32", "int64"}
)
_BOOL_TYPES = frozenset({"bool", "boolean"})  # 布尔兼容采集数据类型
_STRING_TYPES = frozenset({"str", "string", "text"})  # 字符串兼容数据类型
_DATASET_KEY_PARTS = 3  # 台账键标准分段数


@dataclass(frozen=True)
class ResolvedBindingItem:
    """记录单条批量绑点规划后的目标槽位与最终写入载荷。"""

    row: BatchBindingRowOut
    target_node_id: uuid.UUID | None = None
    field_key: str | None = None
    payload: dict[str, Any] | None = None


@dataclass(frozen=True)
class MatchOutcome:
    """记录单条绑定在候选池中的来源解析结果。"""

    node_key: str | None = None
    dataset_key: str | None = None
    candidate_dtype: str | None = None
    candidate_keys: tuple[str, ...] = ()
    error_status: BatchBindingStatus | None = None


@dataclass(frozen=True)
class PreResolvedItem:
    """保存批量绑点预扫描阶段得到的目标槽位与候选匹配结果。"""

    field_key: str | None
    entity_id: str | None
    entity_slot: str | None
    outcome: MatchOutcome | None = None


@dataclass(frozen=True)
class PlanContext:
    """汇总批量绑点逐行评估所需的只读上下文快照。"""

    nodes_by_id: Mapping[uuid.UUID, DashboardNode]
    existing_by_slot: Mapping[tuple[uuid.UUID, str], DashboardBinding]
    duplicate_slots: frozenset[tuple[uuid.UUID, str]]
    candidates: Sequence[BindingCandidateIn]
    point_specs: Mapping[str, PointSpec]
    known_points: frozenset[str]
    dataset_columns: Mapping[str, frozenset[str]]
    should_overwrite: bool
    should_skip_existing: bool


def entity_rows_for_node(node: DashboardNode) -> list[EntitySlotRow]:
    """解析 2D 或 3D 孪生节点的受管稳定实体绑定行列表。Args: node。"""
    config = node.config_json or {}
    if node.module_type == "twin-2d-view":
        scene = config.get("twin2d")
        if isinstance(scene, dict):
            return list(
                resolve_twin2d_binding_rows(cast(dict[str, Any], scene)).rows
            )
    if node.module_type == "twin-view":
        twin = config.get("twin")
        if isinstance(twin, dict):
            return list(
                resolve_twin3d_binding_rows(cast(dict[str, Any], twin)).rows
            )
    return []


def _row_field_key(row: EntitySlotRow) -> str:
    """将实体绑定行拼接为标准槽位键字符串。Args: row。"""
    sub_slot = row.sub_slots[0] if row.sub_slots else "value"
    return f"{row.slot_key}[{row.index}].{sub_slot}"


def resolve_target_field_key(
    node: DashboardNode,
    item: BatchBindingTargetIn,
    *,
    entity_rows: Sequence[EntitySlotRow] | None = None,
) -> tuple[str | None, str | None, str | None]:
    """按显式槽键或稳定实体标识解析目标绑定槽键。

    Args: node, item, entity_rows。
    """
    if item.field_key:
        return item.field_key, item.entity_id, item.entity_slot
    rows = (
        entity_rows if entity_rows is not None else entity_rows_for_node(node)
    )
    matches = [
        row
        for row in rows
        if row.entity_id == item.entity_id
        and (not item.entity_slot or row.entity_slot == item.entity_slot)
    ]
    if len(matches) == 1:
        matched = matches[0]
        return _row_field_key(matched), matched.entity_id, matched.entity_slot
    return None, item.entity_id, item.entity_slot


def _type_compatible(expected: str | None, actual: str | None) -> bool:
    """校验候选数据类型与槽位期望类型是否兼容。Args: expected, actual。"""
    if not expected or expected == "any" or not actual:
        return True
    normalized = actual.strip().lower()
    if expected == "number":
        return normalized in _NUMERIC_TYPES
    if expected == "boolean":
        return normalized in _BOOL_TYPES
    if expected == "string":
        return normalized in _STRING_TYPES
    return True


def _slot_expected_type(
    node: DashboardNode, field_key: str, item: BatchBindingTargetIn
) -> str | None:
    """推导目标槽期望的数据类型（显式优先，次选 2D 数值/开关槽）。

    Args: node, field_key, item。
    """
    if item.expected_value_type is not None:
        return item.expected_value_type
    if node.module_type == "twin-2d-view" and field_key.startswith(
        "nodeValues["
    ):
        return "number"
    if node.module_type == "twin-2d-view" and field_key.startswith(
        "edgeValues["
    ):
        return "boolean"
    return None


def _existing_target_label(binding: DashboardBinding) -> str | None:
    """提取既有绑定的来源标识用于冲突展示。Args: binding。"""
    if binding.source_kind == "opcua":
        return binding.node_key
    detail = binding.detail_json or {}
    if binding.source_kind == "dataset":
        return str(detail.get("dataset_key") or "") or None
    if binding.source_kind == "archive":
        return str(detail.get("node_key") or "") or None
    return None


def _target_from_binding(
    node_id: uuid.UUID,
    field_key: str,
    binding: DashboardBinding,
    *,
    entity_id: str | None = None,
    entity_slot: str | None = None,
) -> BatchBindingTargetIn:
    """将已有绑定克隆为目标节点的待规划绑定条目。

    Args: node_id, field_key, binding, entity_id, entity_slot。
    """
    detail = deepcopy(binding.detail_json) if binding.detail_json else None
    dataset_key = (
        str(detail.get("dataset_key") or "")
        if binding.source_kind == "dataset" and detail
        else None
    )
    return BatchBindingTargetIn(
        node_id=node_id,
        field_key=field_key,
        entity_id=entity_id,
        entity_slot=entity_slot,
        source_kind=cast(Any, binding.source_kind),
        node_key=binding.node_key,
        dataset_key=dataset_key,
        static_value_json=deepcopy(binding.static_value_json),
        compute_json=deepcopy(binding.compute_json),
        detail_json=detail,
        transform_json=deepcopy(binding.transform_json),
    )


def expand_copy_items(
    copy_spec: CopyBindingsIn,
    nodes_by_id: Mapping[uuid.UUID, DashboardNode],
    state: DashboardState,
) -> tuple[list[BatchBindingTargetIn], ResolvedBindingItem | None]:
    """按稳定实体标识或槽键从源节点展开复制到目标节点的绑定条目。

    Args: copy_spec, nodes_by_id, state。
    """
    source_node = nodes_by_id.get(copy_spec.from_node_id)
    target_node = nodes_by_id.get(copy_spec.to_node_id)
    if source_node is None or target_node is None:
        return (
            [],
            ResolvedBindingItem(
                row=BatchBindingRowOut(
                    index=0,
                    node_id=copy_spec.to_node_id,
                    field_key=None,
                    status="invalid_target",
                    action="block",
                    source_kind="opcua",
                    message="复制绑定的源节点或目标节点不在当前大屏内",
                )
            ),
        )
    source_bindings = state.bindings_of(source_node.id)
    if copy_spec.match_by == "field_key":
        return (
            [
                _target_from_binding(target_node.id, binding.field_key, binding)
                for binding in source_bindings
            ],
            None,
        )
    source_rows: dict[str, tuple[str, str, str]] = {}
    for row in entity_rows_for_node(source_node):
        for sub_slot in row.sub_slots:
            source_rows[f"{row.slot_key}[{row.index}].{sub_slot}"] = (
                row.entity_id,
                row.entity_slot,
                sub_slot,
            )
    target_rows: dict[tuple[str, str, str], str] = {}
    for row in entity_rows_for_node(target_node):
        for sub_slot in row.sub_slots:
            target_rows[(row.entity_id, row.entity_slot, sub_slot)] = (
                f"{row.slot_key}[{row.index}].{sub_slot}"
            )
    expanded: list[BatchBindingTargetIn] = []
    for binding in source_bindings:
        identity = source_rows.get(binding.field_key)
        target_key = (
            target_rows.get(identity)
            if identity is not None
            else binding.field_key
        )
        if target_key is not None:
            expanded.append(
                _target_from_binding(
                    target_node.id,
                    target_key,
                    binding,
                    entity_id=identity[0] if identity else None,
                    entity_slot=identity[1] if identity else None,
                )
            )
    return expanded, None


def _explicit_source_outcome(
    item: BatchBindingTargetIn,
) -> MatchOutcome | None:
    """解析条目显式声明的点位、台账或非点位来源。Args: item。"""
    if item.source_kind == "opcua" and item.node_key:
        return MatchOutcome(
            node_key=item.node_key, candidate_keys=(item.node_key,)
        )
    if item.source_kind == "dataset":
        key = item.dataset_key or (
            str((item.detail_json or {}).get("dataset_key") or "") or None
        )
        if key:
            return MatchOutcome(dataset_key=key, candidate_keys=(key,))
    if item.source_kind in {"static", "computed", "archive"}:
        return MatchOutcome(node_key=item.node_key)
    return None


def match_candidate(
    item: BatchBindingTargetIn,
    candidates: Sequence[BindingCandidateIn],
    entity_id: str | None,
    entity_slot: str | None,
) -> MatchOutcome:
    """按显式标识或稳定实体身份在候选池中解析唯一来源。

    Args: item, candidates, entity_id, entity_slot。
    """
    explicit = _explicit_source_outcome(item)
    if explicit is not None:
        return explicit
    if not entity_id:
        return MatchOutcome(error_status="missing_candidate")
    matched = [
        candidate
        for candidate in candidates
        if candidate.entity_id == entity_id
        and (not entity_slot or candidate.entity_slot == entity_slot)
        and (
            (item.source_kind == "opcua" and bool(candidate.node_key))
            or (item.source_kind == "dataset" and bool(candidate.dataset_key))
        )
    ]
    keys = tuple(
        str(candidate.node_key or candidate.dataset_key or "")
        for candidate in matched
    )
    if not matched:
        return MatchOutcome(error_status="missing_candidate")
    if len(matched) > 1:
        return MatchOutcome(
            candidate_keys=keys, error_status="ambiguous_candidates"
        )
    chosen = matched[0]
    return MatchOutcome(
        node_key=chosen.node_key,
        dataset_key=chosen.dataset_key,
        candidate_dtype=chosen.data_type,
        candidate_keys=keys,
    )


async def lookup_datasets(
    session: AsyncSession, keys: Sequence[str]
) -> dict[str, frozenset[str]]:
    """按台账编码批量查询已存在的台账列键集合。Args: session, keys。"""
    found: dict[str, frozenset[str]] = {}
    for key in sorted(set(keys)):
        parts = key.split(":")
        if len(parts) != _DATASET_KEY_PARTS or parts[0] != "ds":
            continue
        code = parts[1].strip()
        if code and code not in found:
            try:
                latest = await record_read.read_latest_by_code(
                    session, code=code
                )
            except (AppError, SQLAlchemyError):
                latest = None
            if latest is not None:
                found[code] = latest.column_keys
    return found


def _build_write_payload(
    item: BatchBindingTargetIn,
    node_key: str | None,
    dataset_key: str | None,
) -> dict[str, Any]:
    """组装单条通过校验的绑定落库字段字典。

    Args: item, node_key, dataset_key。
    """
    detail = deepcopy(item.detail_json) if item.detail_json else None
    if item.source_kind == "dataset" and dataset_key:
        detail = {**(detail or {}), "dataset_key": dataset_key}
    return {
        "source_kind": item.source_kind,
        "node_key": node_key if item.source_kind == "opcua" else None,
        "static_value_json": deepcopy(item.static_value_json),
        "compute_json": deepcopy(item.compute_json),
        "detail_json": detail,
        "transform_json": deepcopy(item.transform_json),
    }


def _blocked_row(
    index: int,
    item: BatchBindingTargetIn,
    status: BatchBindingStatus,
    message: str,
    *,
    locator: tuple[str | None, str | None, str | None] = (None, None, None),
    outcome: MatchOutcome | None = None,
) -> ResolvedBindingItem:
    """构造单条被阻断的批量绑点行结果。

    Args: index, item, status, message, locator, outcome。
    """
    field_key, entity_id, entity_slot = locator
    return ResolvedBindingItem(
        row=BatchBindingRowOut(
            index=index,
            node_id=item.node_id,
            field_key=field_key,
            entity_id=entity_id if entity_id is not None else item.entity_id,
            entity_slot=(
                entity_slot if entity_slot is not None else item.entity_slot
            ),
            status=status,
            action="block",
            source_kind=item.source_kind,
            resolved_node_key=outcome.node_key if outcome else None,
            resolved_dataset_key=outcome.dataset_key if outcome else None,
            candidate_keys=list(outcome.candidate_keys) if outcome else [],
            message=message,
        )
    )


def _validate_source_and_type(
    index: int,
    item: BatchBindingTargetIn,
    node: DashboardNode,
    locator: tuple[str, str | None, str | None],
    outcome: MatchOutcome,
    plan_context: PlanContext,
) -> ResolvedBindingItem | None:
    """校验候选点位/台账存在性与槽位数据类型兼容性。

    Args: index, item, node, locator, outcome, plan_context。
    """
    field_key = locator[0]
    if item.source_kind == "opcua" and (
        not outcome.node_key
        or outcome.node_key not in plan_context.known_points
    ):
        return _blocked_row(
            index,
            item,
            "missing_candidate",
            f"采集点位不存在：{outcome.node_key or '<空>'}",
            locator=locator,
            outcome=outcome,
        )
    if item.source_kind == "dataset":
        parts = (outcome.dataset_key or "").split(":")
        is_valid_dataset = (
            len(parts) == _DATASET_KEY_PARTS
            and parts[0] == "ds"
            and parts[1] in plan_context.dataset_columns
            and parts[2] in plan_context.dataset_columns[parts[1]]
        )
        if not is_valid_dataset:
            return _blocked_row(
                index,
                item,
                "missing_candidate",
                f"台账或列不存在：{outcome.dataset_key or '<空>'}",
                locator=locator,
                outcome=outcome,
            )
    actual_dtype = (
        plan_context.point_specs[outcome.node_key].data_type
        if outcome.node_key and outcome.node_key in plan_context.point_specs
        else outcome.candidate_dtype
    )
    expected_dtype = _slot_expected_type(node, field_key, item)
    if not _type_compatible(expected_dtype, actual_dtype):
        return _blocked_row(
            index,
            item,
            "type_mismatch",
            f"数据类型不匹配：期望 {expected_dtype}，实际为 {actual_dtype}",
            locator=locator,
            outcome=outcome,
        )
    return None


def _finalize_matched_item(
    index: int,
    item: BatchBindingTargetIn,
    locator: tuple[str, str | None, str | None],
    outcome: MatchOutcome,
    plan_context: PlanContext,
) -> ResolvedBindingItem:
    """结合目标槽既有绑定状态决定创建、覆盖、跳过或阻断。

    Args: index, item, locator, outcome, plan_context。
    """
    field_key, entity_id, entity_slot = locator
    existing = plan_context.existing_by_slot.get((item.node_id, field_key))
    if existing is not None and not plan_context.should_overwrite:
        action = "skip" if plan_context.should_skip_existing else "block"
        message = (
            "目标槽位已有绑定，按 skip_existing 策略跳过"
            if plan_context.should_skip_existing
            else "目标槽位已有绑定，未显式开启 overwrite 禁止覆盖"
        )
        return ResolvedBindingItem(
            row=BatchBindingRowOut(
                index=index,
                node_id=item.node_id,
                field_key=field_key,
                entity_id=entity_id,
                entity_slot=entity_slot,
                status="conflict_existing",
                action=action,
                source_kind=item.source_kind,
                resolved_node_key=outcome.node_key,
                resolved_dataset_key=outcome.dataset_key,
                existing_source_kind=existing.source_kind,
                existing_target=_existing_target_label(existing),
                candidate_keys=list(outcome.candidate_keys),
                message=message,
            )
        )
    return ResolvedBindingItem(
        row=BatchBindingRowOut(
            index=index,
            node_id=item.node_id,
            field_key=field_key,
            entity_id=entity_id,
            entity_slot=entity_slot,
            status="unique_match",
            action="update" if existing is not None else "create",
            source_kind=item.source_kind,
            resolved_node_key=outcome.node_key,
            resolved_dataset_key=outcome.dataset_key,
            existing_source_kind=(
                existing.source_kind if existing is not None else None
            ),
            existing_target=(
                _existing_target_label(existing)
                if existing is not None
                else None
            ),
            candidate_keys=list(outcome.candidate_keys),
            message="就绪",
        ),
        target_node_id=item.node_id,
        field_key=field_key,
        payload=_build_write_payload(
            item, outcome.node_key, outcome.dataset_key
        ),
    )


def evaluate_binding_item(
    index: int,
    item: BatchBindingTargetIn,
    plan_context: PlanContext,
    *,
    pre_resolved: PreResolvedItem | None = None,
) -> ResolvedBindingItem:
    """对单条批量绑点条目执行目标解析、候选匹配、类型与冲突判定。

    Args: index, item, plan_context, pre_resolved。
    """
    node = plan_context.nodes_by_id.get(item.node_id)
    if node is None:
        return _blocked_row(
            index,
            item,
            "invalid_target",
            "目标节点不在当前大屏内",
            locator=(item.field_key, item.entity_id, item.entity_slot),
        )
    if pre_resolved is not None:
        field_key = pre_resolved.field_key
        entity_id = pre_resolved.entity_id
        entity_slot = pre_resolved.entity_slot
    else:
        field_key, entity_id, entity_slot = resolve_target_field_key(node, item)
    if field_key is None:
        return _blocked_row(
            index,
            item,
            "invalid_target",
            "无法按稳定实体标识唯一定位目标槽位",
            locator=(None, entity_id, entity_slot),
        )
    locator = (field_key, entity_id, entity_slot)
    if (item.node_id, field_key) in plan_context.duplicate_slots:
        return _blocked_row(
            index,
            item,
            "duplicate_target",
            f"同一批次中重复指定了目标槽 {field_key}",
            locator=locator,
        )
    outcome = (
        pre_resolved.outcome
        if pre_resolved is not None and pre_resolved.outcome is not None
        else match_candidate(
            item, plan_context.candidates, entity_id, entity_slot
        )
    )
    if outcome.error_status is not None:
        message = (
            "存在多个候选点位，需显式指定唯一标识"
            if outcome.error_status == "ambiguous_candidates"
            else "未找到匹配的候选点位或台账列"
        )
        return _blocked_row(
            index,
            item,
            outcome.error_status,
            message,
            locator=locator,
            outcome=outcome,
        )
    if source_error := _validate_source_and_type(
        index, item, node, locator, outcome, plan_context
    ):
        return source_error
    return _finalize_matched_item(index, item, locator, outcome, plan_context)
