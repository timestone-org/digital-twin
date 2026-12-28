"""在 2D 与 3D 孪生配置变更时按稳定实体标识重映射数组绑定并拦截错绑风险。"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, Literal, cast

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import FieldError, ValidationFailed
from platform_server.apps.dashboard.models import DashboardBinding
from platform_server.apps.dashboard.services.binding_rows import (
    TWIN2D_MANAGED_SLOTS,
    TWIN3D_MANAGED_SLOTS,
    Document,
    EntitySlotRow,
    RowTable,
    builtin_twin2d_style_slots,
    extract_builtin_style_slots,
    resolve_twin2d_binding_rows,
    resolve_twin3d_binding_rows,
)
from platform_server.apps.dashboard.services.module_catalog import (
    parse_field_key,
)

__all__ = [
    "BindingRemapPlan",
    "BindingSnapshot",
    "RemapMove",
    "apply_db_binding_remap",
    "apply_doc_binding_remap",
    "builtin_twin2d_style_slots",
    "extract_builtin_style_slots",
    "plan_binding_remap",
    "resolve_twin2d_binding_rows",
    "resolve_twin3d_binding_rows",
    "snapshots_from_dicts",
    "snapshots_from_models",
    "supports_binding_remap",
]

_MANAGED_BY_MODULE: dict[str, dict[str, tuple[str, ...]]] = {  # 模块受管槽映射
    "twin-2d-view": TWIN2D_MANAGED_SLOTS,
    "twin-view": TWIN3D_MANAGED_SLOTS,
}
_SUBDOC_KEY_BY_MODULE: dict[str, str] = {  # 模块子文档键名映射
    "twin-2d-view": "twin2d",
    "twin-view": "twin",
}


@dataclass(frozen=True)
class BindingSnapshot:
    """承载参与重映射规划的最小绑定快照信息。"""

    binding_id: str
    field_key: str
    source_kind: str
    compute_json: dict[str, Any] | None = None


@dataclass(frozen=True)
class RemapMove:
    """描述单条绑定键或计算输入槽的迁移明细。"""

    binding_id: str
    kind: Literal["field_key", "compute_input"]
    before_field_key: str
    after_field_key: str
    entity_id: str
    entity_slot: str
    label: str

    def to_dict(self) -> dict[str, object]:
        """将迁移明细转换为可序列化的字典结构。"""
        entry: dict[str, object] = {
            "binding_id": self.binding_id,
            "kind": self.kind,
            "before_field_key": self.before_field_key,
            "after_field_key": self.after_field_key,
            "entity_id": self.entity_id,
            "label": self.label,
        }
        if self.entity_slot:
            entry["entity_slot"] = self.entity_slot
        return entry


@dataclass(frozen=True)
class BindingRemapPlan:
    """保存整批绑定的目标键更新、计算规格更新与迁移明细。"""

    field_key_updates: dict[str, str]
    compute_updates: dict[str, dict[str, Any]]
    moves: tuple[RemapMove, ...]

    @property
    def has_changes(self) -> bool:
        """判断本次规划是否产生实际绑定变更。"""
        return bool(self.field_key_updates or self.compute_updates)

    def to_dicts(self) -> list[dict[str, object]]:
        """将全部迁移明细序列化为字典列表。"""
        return [move.to_dict() for move in self.moves]


@dataclass(frozen=True)
class _RemapIndex:
    """封装受管槽重映射查表索引。"""

    managed: Mapping[str, tuple[str, ...]]
    before_pos: Mapping[tuple[str, int], EntitySlotRow]
    after_id: Mapping[tuple[str, str, str], EntitySlotRow]


_EMPTY_PLAN = BindingRemapPlan(
    field_key_updates={}, compute_updates={}, moves=()
)  # 无变更空重映射计划


def supports_binding_remap(module_type: str) -> bool:
    """判断指定模块类型是否需要配置变更绑定重映射保护。

    Args: module_type。
    """
    return module_type in _MANAGED_BY_MODULE


def _active_managed_slots(
    bindings: Sequence[BindingSnapshot],
    managed: Mapping[str, tuple[str, ...]],
) -> set[str]:
    """提取现有绑定与计算输入引用涉及的受管数组槽集合。

    Args: bindings, managed。
    """
    active: set[str] = set()
    for binding in bindings:
        parsed = parse_field_key(binding.field_key)
        if parsed and parsed.array_index is not None and parsed.slot in managed:
            active.add(parsed.slot)
        if binding.source_kind == "computed" and isinstance(
            binding.compute_json, dict
        ):
            raw_inputs = binding.compute_json.get("inputs")
            if isinstance(raw_inputs, list):
                for item in cast(list[object], raw_inputs):
                    if not isinstance(item, str):
                        continue
                    in_parsed = parse_field_key(item)
                    if (
                        in_parsed
                        and in_parsed.array_index is not None
                        and in_parsed.slot in managed
                    ):
                        active.add(in_parsed.slot)
    return active


def _row_signature(
    table: RowTable, slots: set[str]
) -> list[tuple[str, str, str]]:
    """生成受管槽内按序排列的实体身份签名列表。Args: table, slots。"""
    return [
        (row.slot_key, row.entity_id, row.entity_slot)
        for row in table.rows
        if row.slot_key in slots
    ]


def _check_table_integrity(
    table: RowTable,
    active_slots: set[str],
    phase: str,
    errors: list[FieldError],
) -> None:
    """校验绑定行表中受管槽的身份完整性与唯一性。

    Args: table, active_slots, phase, errors。
    """
    if "nodeValues" in active_slots:
        errors.extend(
            FieldError(
                field=f"twin2d.nodes[{ref.node_index}].styleId",
                code="binding_remap_unknown_style",
                message=(
                    f"{phase}配置中节点 {ref.node_id or ref.node_index} "
                    f"引用了未知样式 {ref.style_id}，无法可靠重映射绑定"
                ),
            )
            for ref in table.unknown_styles
        )
    for slot_key in sorted(active_slots):
        slot_rows = [row for row in table.rows if row.slot_key == slot_key]
        if any(not row.entity_id for row in slot_rows):
            errors.append(
                FieldError(
                    field=slot_key,
                    code="binding_remap_missing_identity",
                    message=(
                        f"{phase}配置中 {slot_key} 存在缺少稳定标识的条目，"
                        "已阻止修改以免错绑"
                    ),
                )
            )
        counts = Counter(
            (row.entity_id, row.entity_slot)
            for row in slot_rows
            if row.entity_id
        )
        for (entity_id, entity_slot), count in counts.items():
            if count > 1:
                suffix = f"::{entity_slot}" if entity_slot else ""
                errors.append(
                    FieldError(
                        field=slot_key,
                        code="binding_remap_ambiguous_identity",
                        message=(
                            f"{phase}配置中 {slot_key} 存在重复标识 "
                            f"{entity_id}{suffix}（出现 {count} 次），"
                            "无法确定唯一绑定映射"
                        ),
                    )
                )


def _map_managed_key(
    field_key: str,
    index: _RemapIndex,
) -> tuple[str | None, EntitySlotRow | None, str | None]:
    """映射单个受管槽位键，返回目标键、原实体行与错误码。

    Args: field_key, index。
    """
    parsed = parse_field_key(field_key)
    if (
        parsed is None
        or parsed.array_index is None
        or parsed.sub_key is None
        or parsed.slot not in index.managed
    ):
        return field_key, None, None
    src = index.before_pos.get((parsed.slot, parsed.array_index))
    if src is None:
        return None, None, "binding_remap_unmapped_source"
    dst = index.after_id.get((parsed.slot, src.entity_id, src.entity_slot))
    if dst is None:
        return None, src, "binding_remap_deleted_target"
    return f"{parsed.slot}[{dst.index}].{parsed.sub_key}", src, None


def _build_plan_from_tables(
    bindings: Sequence[BindingSnapshot],
    managed: Mapping[str, tuple[str, ...]],
    before_table: RowTable,
    after_table: RowTable,
) -> BindingRemapPlan:
    """根据变更前后的绑定行表构建迁移计划并在失配时抛出校验错误。

    Args: bindings, managed, before_table, after_table。
    """
    index = _RemapIndex(
        managed=managed,
        before_pos={
            (row.slot_key, row.index): row for row in before_table.rows
        },
        after_id={
            (row.slot_key, row.entity_id, row.entity_slot): row
            for row in after_table.rows
        },
    )
    errors: list[FieldError] = []
    field_updates: dict[str, str] = {}
    compute_updates: dict[str, dict[str, Any]] = {}
    moves: list[RemapMove] = []
    for binding in bindings:
        next_key, src, error_code = _map_managed_key(binding.field_key, index)
        if error_code is not None:
            errors.append(_binding_error(binding.field_key, src, error_code))
        elif next_key is not None and next_key != binding.field_key and src:
            field_updates[binding.binding_id] = next_key
            moves.append(
                RemapMove(
                    binding_id=binding.binding_id,
                    kind="field_key",
                    before_field_key=binding.field_key,
                    after_field_key=next_key,
                    entity_id=src.entity_id,
                    entity_slot=src.entity_slot,
                    label=src.label,
                )
            )
        _plan_compute_inputs(binding, index, compute_updates, moves, errors)
    if errors:
        raise ValidationFailed(
            "配置变更会导致已有绑定失效或错位，已阻止修改",
            details=tuple(errors),
        )
    return BindingRemapPlan(
        field_key_updates=field_updates,
        compute_updates=compute_updates,
        moves=tuple(moves),
    )


def _plan_compute_inputs(
    binding: BindingSnapshot,
    index: _RemapIndex,
    compute_updates: dict[str, dict[str, Any]],
    moves: list[RemapMove],
    errors: list[FieldError],
) -> None:
    """规划单条派生绑定的输入槽键迁移。

    Args: binding, index, compute_updates, moves, errors。
    """
    if binding.source_kind != "computed" or not isinstance(
        binding.compute_json, dict
    ):
        return
    raw_inputs = binding.compute_json.get("inputs")
    if not isinstance(raw_inputs, list):
        return
    new_inputs: list[object] = []
    has_changed = False
    for raw_item in cast(list[object], raw_inputs):
        if not isinstance(raw_item, str):
            new_inputs.append(raw_item)
            continue
        mapped, src, error_code = _map_managed_key(raw_item, index)
        if error_code is not None or mapped is None:
            errors.append(
                _binding_error(
                    f"{binding.field_key}.compute_json.inputs",
                    src,
                    "binding_remap_computed_input_lost",
                    source_key=raw_item,
                )
            )
            new_inputs.append(raw_item)
            continue
        if mapped != raw_item and src is not None:
            has_changed = True
            moves.append(
                RemapMove(
                    binding_id=binding.binding_id,
                    kind="compute_input",
                    before_field_key=raw_item,
                    after_field_key=mapped,
                    entity_id=src.entity_id,
                    entity_slot=src.entity_slot,
                    label=src.label,
                )
            )
        new_inputs.append(mapped)
    if has_changed:
        updated = deepcopy(binding.compute_json)
        updated["inputs"] = new_inputs
        compute_updates[binding.binding_id] = updated


def _binding_error(
    field: str,
    src: EntitySlotRow | None,
    code: str,
    *,
    source_key: str | None = None,
) -> FieldError:
    """构造带受影响设备与槽位详情的绑定重映射拦截错误。

    Args: field, src, code, source_key。
    """
    target_key = source_key or field
    if src is None:
        return FieldError(
            field=field,
            code=code,
            message=(
                f"绑定槽 {target_key} 在修改前配置中无对应实体，无法安全迁移"
            ),
        )
    slot_part = f"::{src.entity_slot}" if src.entity_slot else ""
    return FieldError(
        field=field,
        code=code,
        message=(
            f"实体 {src.label}（{src.entity_id}{slot_part}）已绑定到 "
            f"{target_key}，删除或取消引用前请先解除绑定"
        ),
    )


def plan_binding_remap(
    module_type: str,
    before_config: Document,
    after_config: Document,
    bindings: Sequence[BindingSnapshot],
    *,
    builtin_slots: Mapping[str, Sequence[dict[str, Any]]] | None = None,
    pre_resolved_tables: tuple[RowTable, RowTable] | None = None,
) -> BindingRemapPlan:
    """计算 2D 或 3D 节点配置变更所需的绑定重映射计划。

    Args: module_type, before_config, after_config, bindings, builtin_slots,
        pre_resolved_tables。
    """
    managed = _MANAGED_BY_MODULE.get(module_type)
    if managed is None or not bindings:
        return _EMPTY_PLAN
    subdoc_key = _SUBDOC_KEY_BY_MODULE[module_type]
    before_sub = before_config.get(subdoc_key)
    after_sub = after_config.get(subdoc_key)
    if before_sub == after_sub:
        return _EMPTY_PLAN
    active_slots = _active_managed_slots(bindings, managed)
    if not active_slots:
        return _EMPTY_PLAN
    if not isinstance(before_sub, dict) or not isinstance(after_sub, dict):
        raise ValidationFailed(
            "配置变更缺少孪生子文档，已阻止修改以免现有绑定失效",
            details=(
                FieldError(
                    field=subdoc_key,
                    code="binding_remap_missing_config",
                    message=(
                        f"节点存在 {len(bindings)} 条受管绑定，"
                        f"修改 {subdoc_key} 时必须保留完整子文档对象"
                    ),
                ),
            ),
        )
    before_doc = cast(Document, before_sub)
    after_doc = cast(Document, after_sub)
    if pre_resolved_tables is not None:
        before_table, after_table = pre_resolved_tables
    elif module_type == "twin-2d-view":
        before_table = resolve_twin2d_binding_rows(
            before_doc, builtin_slots=builtin_slots
        )
        after_table = resolve_twin2d_binding_rows(
            after_doc, builtin_slots=builtin_slots
        )
    else:
        before_table = resolve_twin3d_binding_rows(before_doc)
        after_table = resolve_twin3d_binding_rows(after_doc)
    if (
        _row_signature(before_table, active_slots)
        == _row_signature(after_table, active_slots)
        and before_table.unknown_styles == after_table.unknown_styles
    ):
        return _EMPTY_PLAN
    errors: list[FieldError] = []
    _check_table_integrity(before_table, active_slots, "修改前", errors)
    _check_table_integrity(after_table, active_slots, "修改后", errors)
    if errors:
        raise ValidationFailed(
            "配置变更存在身份重复、缺失或未知样式，已阻止修改以免错绑",
            details=tuple(errors),
        )
    return _build_plan_from_tables(bindings, managed, before_table, after_table)


def snapshots_from_models(
    bindings: Sequence[DashboardBinding],
) -> list[BindingSnapshot]:
    """将数据库绑定模型列表转换为重映射快照列表。Args: bindings。"""
    return [
        BindingSnapshot(
            binding_id=str(item.id),
            field_key=item.field_key,
            source_kind=item.source_kind,
            compute_json=item.compute_json,
        )
        for item in bindings
    ]


def snapshots_from_dicts(
    bindings: Sequence[Mapping[str, Any]],
) -> list[BindingSnapshot]:
    """将大屏文档字典中的绑定列表转换为重映射快照列表。Args: bindings。"""
    return [
        BindingSnapshot(
            binding_id=str(item.get("id") or f"idx:{index}"),
            field_key=str(item.get("field_key") or ""),
            source_kind=str(item.get("source_kind") or ""),
            compute_json=(
                cast(dict[str, Any], item["compute_json"])
                if isinstance(item.get("compute_json"), dict)
                else None
            ),
        )
        for index, item in enumerate(bindings)
    ]


async def apply_db_binding_remap(
    session: AsyncSession,
    bindings: Sequence[DashboardBinding],
    plan: BindingRemapPlan,
) -> None:
    """在同一事务内以两阶段暂存方式原子应用绑定重映射。

    Args: session, bindings, plan。
    """
    if not plan.has_changes:
        return
    by_id = {str(item.id): item for item in bindings}
    parked = False
    for binding_id in plan.field_key_updates:
        row = by_id.get(binding_id)
        if row is not None:
            row.field_key = f"~{row.id.hex}"
            parked = True
    if parked:
        await session.flush()
    for binding_id, next_key in plan.field_key_updates.items():
        row = by_id.get(binding_id)
        if row is not None:
            row.field_key = next_key
    for binding_id, next_compute in plan.compute_updates.items():
        row = by_id.get(binding_id)
        if row is not None:
            row.compute_json = next_compute
            if hasattr(row, "_sa_instance_state"):
                flag_modified(row, "compute_json")
    await session.flush()


def apply_doc_binding_remap(
    bindings: Sequence[dict[str, Any]],
    plan: BindingRemapPlan,
) -> None:
    """就地更新内存候选大屏文档中的绑定槽位键与派生输入引用。

    Args: bindings, plan。
    """
    if not plan.has_changes:
        return
    for index, item in enumerate(bindings):
        binding_id = str(item.get("id") or f"idx:{index}")
        if binding_id in plan.field_key_updates:
            item["field_key"] = plan.field_key_updates[binding_id]
        if binding_id in plan.compute_updates:
            item["compute_json"] = plan.compute_updates[binding_id]
