"""提供模块数组配置行与 2D 实体行的安全增删及绑定影响提示与迁移（DT-08）。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any, Literal, cast

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import FieldError, ValidationFailed
from platform_server.apps.dashboard.crud import binding_crud, node_crud
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.authoring_ops import (
    ConfigRowBindingImpactOut,
    MutateConfigRowsIn,
    MutateConfigRowsOut,
)
from platform_server.apps.dashboard.schemas.module_type import ConfigFieldOut
from platform_server.apps.dashboard.services.binding_remap import (
    BindingRemapPlan,
    apply_db_binding_remap,
    plan_binding_remap,
    resolve_twin2d_binding_rows,
    resolve_twin3d_binding_rows,
    snapshots_from_models,
    supports_binding_remap,
)
from platform_server.apps.dashboard.services.binding_rows import RowTable
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    require_dashboard,
    require_version,
)
from platform_server.apps.dashboard.services.module_catalog import (
    ModuleCatalog,
    parse_field_key,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
    record_snapshot,
)

_TWIN2D_COLLECTIONS = frozenset(  # 支持按实体增删的 2D 子文档数组路径
    {"twin2d.nodes", "twin2d.edges", "twin2d.styles"}
)
# 常规模块配置数组键到数组绑定槽名的映射
REGULAR_ARRAY_BINDING_SLOTS: dict[tuple[str, str], str] = {
    ("bar-chart", "items"): "barValues",
    ("calendar-heat", "metrics"): "dayValues",
    ("data-card", "cells"): "cellValues",
    ("data-table", "rows"): "cellValues",
    ("gauge-card", "items"): "gaugeValues",
    ("geo-map", "markers"): "markerValues",
    ("info-card", "items"): "cardValues",
    ("info-list", "items"): "listValues",
    ("pie-chart", "slices"): "sliceValues",
    ("radar-chart", "indicators"): "axisValues",
    ("trend-chart", "series"): "seriesValues",
}


@dataclass(frozen=True)
class _RegularBindingRewrite:
    """封装常规数组槽键删除重排与派生输入改写计划。"""

    field_keys: dict[uuid.UUID, str | None] = field(
        default_factory=dict[uuid.UUID, str | None]
    )
    computes: dict[uuid.UUID, dict[str, Any]] = field(
        default_factory=dict[uuid.UUID, dict[str, Any]]
    )

    @property
    def has_changes(self) -> bool:
        """判断是否存在待落库的常规绑定改写。"""
        return bool(self.field_keys or self.computes)


def _resolve_regular_binding_slot(
    module_type: str, field_key: str, catalog: ModuleCatalog
) -> str | None:
    """将常规模块配置数组键解析为对应的数组绑定槽名。

    Args: module_type, field_key, catalog。
    """
    mapped = REGULAR_ARRAY_BINDING_SLOTS.get((module_type, field_key))
    if mapped is not None:
        return mapped
    if field_key in catalog.slots(module_type).array_fields:
        return field_key
    return None


def _fail_row(field: str, code: str, message: str) -> ValidationFailed:
    """构造带定位字段的配置行增删校验异常。Args: field, code, message。"""
    return ValidationFailed(
        "配置行增删参数不合法",
        details=(FieldError(field=field, code=code, message=message),),
    )


def _item_defaults(field: ConfigFieldOut) -> dict[str, Any]:
    """按模块清单子字段声明构建新配置行的默认字典。Args: field。"""
    defaults: dict[str, Any] = {}
    for sub in field.item_schema or ():
        if sub.default is not None:
            defaults[sub.key] = deepcopy(sub.default)
    return defaults


def _resolve_target_array(
    node: DashboardNode,
    config: dict[str, Any],
    field_key: str,
    catalog: ModuleCatalog,
) -> tuple[list[Any], ConfigFieldOut | None]:
    """定位待操作的目标数组引用及其清单字段定义。

    Args: node, config, field_key, catalog。
    """
    if field_key in _TWIN2D_COLLECTIONS:
        if node.module_type != "twin-2d-view":
            raise _fail_row(
                "field_key",
                "unsupported_field",
                "仅 twin-2d-view 节点支持 twin2d.* 集合增删",
            )
        scene = config.get("twin2d")
        if not isinstance(scene, dict):
            scene = {}
            config["twin2d"] = scene
        sub_key = field_key.split(".", maxsplit=1)[1]
        raw_items = cast(dict[str, Any], scene).get(sub_key)
        if not isinstance(raw_items, list):
            raw_items = []
            cast(dict[str, Any], scene)[sub_key] = raw_items
        return cast(list[Any], raw_items), None
    manifest = catalog.find(node.module_type)
    if manifest is None:
        raise _fail_row("node_id", "unknown_module", "找不到目标节点的模块清单")
    field = next(
        (item for item in manifest.config_schema if item.key == field_key),
        None,
    )
    if field is None or field.type != "array":
        raise _fail_row(
            "field_key",
            "not_array_field",
            f"模块 {node.module_type} 不存在数组配置字段 {field_key}",
        )
    raw_items = config.get(field_key)
    if not isinstance(raw_items, list):
        field_default: object = field.default
        default_val: list[Any] = (
            deepcopy(cast(list[Any], field_default))
            if isinstance(field_default, list)
            else []
        )
        config[field_key] = default_val
        raw_items = default_val
    return cast(list[Any], raw_items), field


def _locate_remove_index(
    items: Sequence[Any], payload: MutateConfigRowsIn
) -> int:
    """按显式下标或稳定实体标识定位待删除数组项索引。Args: items, payload。"""
    if payload.entity_id is not None:
        for index, entry in enumerate(items):
            if (
                isinstance(entry, dict)
                and str(cast(dict[str, Any], entry).get("id") or "")
                == payload.entity_id
            ):
                return index
        raise _fail_row(
            "entity_id",
            "unknown_entity_id",
            f"找不到实体标识为 {payload.entity_id} 的配置行",
        )
    index = payload.remove_index if payload.remove_index is not None else -1
    if index < 0 or index >= len(items):
        raise _fail_row(
            "remove_index",
            "index_out_of_range",
            f"删除下标 {index} 超出数组长度 {len(items)}",
        )
    return index


def _shift_slot_key(
    raw_key: str,
    binding_slot: str,
    action: str,
    affected_index: int,
) -> tuple[Literal["unchanged", "dropped", "reindexed"], str | None]:
    """按配置行增删计算单个绑定槽键的位移结论与目标键名。

    Args: raw_key, binding_slot, action, affected_index。
    """
    parsed = parse_field_key(raw_key)
    if (
        parsed is None
        or parsed.array_index is None
        or parsed.slot != binding_slot
    ):
        return "unchanged", raw_key
    sub = f".{parsed.sub_key}" if parsed.sub_key else ""
    if action == "remove":
        if parsed.array_index == affected_index:
            return "dropped", None
        if parsed.array_index > affected_index:
            return "reindexed", f"{parsed.slot}[{parsed.array_index - 1}]{sub}"
        return "unchanged", raw_key
    if parsed.array_index >= affected_index:
        return "reindexed", f"{parsed.slot}[{parsed.array_index + 1}]{sub}"
    return "unchanged", raw_key


def _analyze_compute_inputs(
    binding: DashboardBinding,
    binding_slot: str,
    action: str,
    affected_index: int,
) -> tuple[list[ConfigRowBindingImpactOut], dict[str, Any] | None]:
    """分析保留的派生绑定输入槽引用在配置行增删后的影响与改写。

    Args: binding, binding_slot, action, affected_index。
    """
    if binding.source_kind != "computed" or not isinstance(
        binding.compute_json, dict
    ):
        return [], None
    raw_inputs = binding.compute_json.get("inputs")
    if not isinstance(raw_inputs, list):
        return [], None
    impacts: list[ConfigRowBindingImpactOut] = []
    next_inputs: list[object] = []
    has_changed = False
    for raw_item in cast(list[object], raw_inputs):
        if not isinstance(raw_item, str):
            next_inputs.append(raw_item)
            continue
        outcome, next_key = _shift_slot_key(
            raw_item, binding_slot, action, affected_index
        )
        if outcome == "dropped":
            impacts.append(
                ConfigRowBindingImpactOut(
                    binding_id=binding.id,
                    field_key=f"{binding.field_key}.compute_json.inputs",
                    impact="dropped",
                    new_field_key=None,
                    message=f"删除该配置行将使派生输入 {raw_item} 失效",
                )
            )
            next_inputs.append(raw_item)
        elif outcome == "reindexed" and next_key is not None:
            impacts.append(
                ConfigRowBindingImpactOut(
                    binding_id=binding.id,
                    field_key=f"{binding.field_key}.compute_json.inputs",
                    impact="reindexed",
                    new_field_key=next_key,
                    message=f"派生输入槽键将调整为 {next_key}",
                )
            )
            next_inputs.append(next_key)
            has_changed = True
        else:
            next_inputs.append(raw_item)
    if not has_changed:
        return impacts, None
    updated = deepcopy(binding.compute_json)
    updated["inputs"] = next_inputs
    return impacts, updated


def _analyze_regular_impacts(
    bindings: Sequence[DashboardBinding],
    binding_slot: str,
    action: str,
    affected_index: int,
) -> tuple[list[ConfigRowBindingImpactOut], _RegularBindingRewrite]:
    """分析常规模块数组增删对数组绑定槽及派生输入引用的影响。

    Args: bindings, binding_slot, action, affected_index。
    """
    impacts: list[ConfigRowBindingImpactOut] = []
    field_keys: dict[uuid.UUID, str | None] = {}
    computes: dict[uuid.UUID, dict[str, Any]] = {}
    for binding in bindings:
        outcome, next_key = _shift_slot_key(
            binding.field_key, binding_slot, action, affected_index
        )
        if outcome == "dropped":
            impacts.append(
                ConfigRowBindingImpactOut(
                    binding_id=binding.id,
                    field_key=binding.field_key,
                    impact="dropped",
                    new_field_key=None,
                    message="删除该配置行将移除其关联绑定",
                )
            )
            field_keys[binding.id] = None
            continue
        if outcome == "reindexed" and next_key is not None:
            direction = "前移" if action == "remove" else "顺延"
            impacts.append(
                ConfigRowBindingImpactOut(
                    binding_id=binding.id,
                    field_key=binding.field_key,
                    impact="reindexed",
                    new_field_key=next_key,
                    message=f"配置行绑定槽键将{direction}为 {next_key}",
                )
            )
            field_keys[binding.id] = next_key
        compute_impacts, next_compute = _analyze_compute_inputs(
            binding, binding_slot, action, affected_index
        )
        impacts.extend(compute_impacts)
        if next_compute is not None:
            computes[binding.id] = next_compute
    return impacts, _RegularBindingRewrite(
        field_keys=field_keys, computes=computes
    )


async def _apply_regular_binding_rewrite(
    session: AsyncSession,
    bindings: Sequence[DashboardBinding],
    rewrite: _RegularBindingRewrite,
) -> None:
    """安全执行常规数组绑定的删除、两阶段槽键重排与派生输入改写。

    Args: session, bindings, rewrite。
    """
    by_id = {binding.id: binding for binding in bindings}
    for binding_id, target_key in rewrite.field_keys.items():
        if target_key is None and binding_id in by_id:
            await session.delete(by_id[binding_id])
    await session.flush()
    reindexed = [
        (by_id[binding_id], target_key)
        for binding_id, target_key in rewrite.field_keys.items()
        if target_key is not None and binding_id in by_id
    ]
    for index, (binding, _) in enumerate(reindexed):
        binding.field_key = f"__row_shift_tmp_{index}_{binding.id.hex[:8]}"
    if reindexed:
        await session.flush()
    for binding, target_key in reindexed:
        binding.field_key = target_key
    for binding_id, next_compute in rewrite.computes.items():
        if binding_id in by_id:
            row = by_id[binding_id]
            row.compute_json = next_compute
            if hasattr(row, "_sa_instance_state"):
                flag_modified(row, "compute_json")
    if reindexed or rewrite.computes:
        await session.flush()


def _apply_array_mutation(
    items: list[Any],
    field_spec: ConfigFieldOut | None,
    payload: MutateConfigRowsIn,
) -> int:
    """校验长度边界并在副本数组上执行新增或删除，返回受影响下标。

    Args: items, field_spec, payload。
    """
    row_count = len(items)
    if payload.action == "add":
        if (
            field_spec is not None
            and field_spec.max_items is not None
            and row_count >= field_spec.max_items
        ):
            raise _fail_row(
                "field_key",
                "max_items_exceeded",
                f"字段 {payload.field_key} 最多允许 {field_spec.max_items} 项",
            )
        seeded = (
            {**_item_defaults(field_spec), **deepcopy(payload.values)}
            if field_spec is not None
            else deepcopy(payload.values)
        )
        affected_index = (
            min(payload.insert_index, row_count)
            if payload.insert_index is not None
            else row_count
        )
        items.insert(affected_index, seeded)
        return affected_index
    if (
        field_spec is not None
        and field_spec.min_items is not None
        and row_count <= field_spec.min_items
    ):
        raise _fail_row(
            "field_key",
            "min_items_reached",
            f"字段 {payload.field_key} 至少保留 {field_spec.min_items} 项",
        )
    affected_index = _locate_remove_index(items, payload)
    items.pop(affected_index)
    return affected_index


def _resolve_twin_row_table(
    module_type: str, config: dict[str, Any]
) -> RowTable | None:
    """解析 2D 或 3D 孪生节点配置对应的受管绑定行表。

    Args: module_type, config。
    """
    if module_type == "twin-2d-view" and isinstance(config.get("twin2d"), dict):
        return resolve_twin2d_binding_rows(
            cast(dict[str, Any], config["twin2d"])
        )
    if module_type == "twin-view" and isinstance(config.get("twin"), dict):
        return resolve_twin3d_binding_rows(cast(dict[str, Any], config["twin"]))
    return None


def _identities_from_table(
    table: RowTable | None,
) -> dict[str, tuple[str, str, str]]:
    """将绑定行表映射为槽键到 (slot_key, entity_id, entity_slot) 的字典。

    Args: table。
    """
    if table is None:
        return {}
    identities: dict[str, tuple[str, str, str]] = {}
    for row in table.rows:
        for sub_slot in row.sub_slots:
            identities[f"{row.slot_key}[{row.index}].{sub_slot}"] = (
                row.slot_key,
                row.entity_id,
                row.entity_slot,
            )
    return identities


def _evaluate_binding_impacts(
    node: DashboardNode,
    node_bindings: Sequence[DashboardBinding],
    configs: tuple[dict[str, Any], dict[str, Any]],
    payload: MutateConfigRowsIn,
    affected_index: int,
    catalog: ModuleCatalog,
) -> tuple[
    list[ConfigRowBindingImpactOut],
    BindingRemapPlan | None,
    list[uuid.UUID],
    _RegularBindingRewrite,
]:
    """统一评估配置行增删对孪生重映射或常规数组槽位绑定的影响。

    Args: node, node_bindings, configs, payload, affected_index, catalog。
    """
    previous_config, next_config = configs
    if supports_binding_remap(node.module_type):
        before_table = _resolve_twin_row_table(
            node.module_type, previous_config
        )
        after_table = _resolve_twin_row_table(node.module_type, next_config)
        before_ids = _identities_from_table(before_table)
        after_identities = set(_identities_from_table(after_table).values())
        dropped_ids: list[uuid.UUID] = []
        surviving: list[DashboardBinding] = []
        impacts: list[ConfigRowBindingImpactOut] = []
        for binding in node_bindings:
            identity = before_ids.get(binding.field_key)
            if identity is not None and identity not in after_identities:
                dropped_ids.append(binding.id)
                impacts.append(
                    ConfigRowBindingImpactOut(
                        binding_id=binding.id,
                        field_key=binding.field_key,
                        impact="dropped",
                        new_field_key=None,
                        message="删除实体将同步移除关联绑定",
                    )
                )
            else:
                surviving.append(binding)
        pre_resolved = (
            (before_table, after_table)
            if before_table is not None and after_table is not None
            else None
        )
        remap_plan = plan_binding_remap(
            node.module_type,
            previous_config,
            next_config,
            snapshots_from_models(surviving),
            pre_resolved_tables=pre_resolved,
        )
        impacts.extend(
            ConfigRowBindingImpactOut(
                binding_id=uuid.UUID(move.binding_id),
                field_key=move.before_field_key,
                impact="reindexed",
                new_field_key=move.after_field_key,
                message=f"实体槽键自动迁移至 {move.after_field_key}",
            )
            for move in remap_plan.moves
        )
        return impacts, remap_plan, dropped_ids, _RegularBindingRewrite()
    binding_slot = _resolve_regular_binding_slot(
        node.module_type, payload.field_key, catalog
    )
    if binding_slot is None:
        return [], None, [], _RegularBindingRewrite()
    impacts, regular_rewrite = _analyze_regular_impacts(
        node_bindings, binding_slot, payload.action, affected_index
    )
    return impacts, None, [], regular_rewrite


async def _persist_row_mutation(
    session: AsyncSession,
    dashboard: Dashboard,
    state: DashboardState,
    node: DashboardNode,
    next_config: dict[str, Any],
    binding_updates: tuple[
        Sequence[DashboardBinding],
        BindingRemapPlan | None,
        Sequence[uuid.UUID],
        _RegularBindingRewrite,
    ],
    caller_id: uuid.UUID | None,
) -> int:
    """持久化配置行修改与绑定迁移，自动留存前序快照并递增版本。

    Args: session, dashboard, state, node, next_config, binding_updates,
        caller_id。
    """
    node_bindings, remap_plan, dropped_twin_ids, regular_rewrite = (
        binding_updates
    )
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_edit",
        label="配置行变更前自动备份",
        created_by=caller_id,
    )
    node.config_json = next_config
    if hasattr(node, "_sa_instance_state"):
        flag_modified(node, "config_json")
    if dropped_twin_ids:
        dropped_set = set(dropped_twin_ids)
        surviving: list[DashboardBinding] = []
        for binding in node_bindings:
            if binding.id in dropped_set:
                await session.delete(binding)
            else:
                surviving.append(binding)
        await session.flush()
        if remap_plan is not None and remap_plan.has_changes:
            await apply_db_binding_remap(session, surviving, remap_plan)
    elif remap_plan is not None and remap_plan.has_changes:
        await apply_db_binding_remap(session, node_bindings, remap_plan)
    elif regular_rewrite.has_changes:
        await _apply_regular_binding_rewrite(
            session, node_bindings, regular_rewrite
        )
    bump_version(dashboard)
    await session.flush()
    return dashboard.row_version


def _check_confirmation_guard(
    payload: MutateConfigRowsIn,
    dropped_impacts: Sequence[ConfigRowBindingImpactOut],
) -> None:
    """在未显式确认且会移除既有绑定时阻断提交并返回明细。

    Args: payload, dropped_impacts。
    """
    if (
        not payload.is_dry_run
        and dropped_impacts
        and not payload.should_confirm_binding_impact
    ):
        raise ValidationFailed(
            "删除的配置行存在既有数据绑定，请先核对影响并显式确认",
            details=tuple(
                FieldError(
                    field=item.field_key,
                    code="binding_impact_confirmation_required",
                    message=item.message,
                )
                for item in dropped_impacts
            ),
        )


def _row_warnings(
    impacts: Sequence[ConfigRowBindingImpactOut], dropped_count: int
) -> list[str]:
    """构造配置行变更涉及绑定时的警告列表。

    Args: impacts, dropped_count。
    """
    if not impacts:
        return []
    return [
        f"本次操作会影响 {len(impacts)} 条既有绑定"
        f"（其中 {dropped_count} 条将被移除），"
        "请确认后再提交（confirm_binding_impact=true）"
    ]


async def _load_row_target(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    payload: MutateConfigRowsIn,
) -> tuple[
    Dashboard, DashboardState | None, DashboardNode, list[DashboardBinding]
]:
    """按预演或落库模式加载配置行变更所需的大屏、目标节点与绑定。

    Args: session, dashboard_id, payload。
    """
    if payload.is_dry_run:
        dashboard = await require_dashboard(session, dashboard_id)
        node = await node_crud.get_in_dashboard(
            session, dashboard.id, payload.node_id
        )
        if node is None:
            raise _fail_row(
                "node_id", "unknown_node_id", "目标节点不在当前大屏内"
            )
        node_bindings = await binding_crud.list_by_nodes(session, [node.id])
        return dashboard, None, node, node_bindings
    dashboard = await locked_dashboard(session, dashboard_id)
    if payload.expected_version is not None:
        require_version(dashboard, payload.expected_version)
    state = await load_state(session, dashboard.id)
    node = next(
        (item for item in state.nodes if item.id == payload.node_id), None
    )
    if node is None:
        raise _fail_row("node_id", "unknown_node_id", "目标节点不在当前大屏内")
    return dashboard, state, node, list(state.bindings_of(node.id))


async def mutate_config_rows(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: MutateConfigRowsIn,
    catalog: ModuleCatalog,
    caller_id: uuid.UUID | None,
) -> MutateConfigRowsOut:
    """安全新增或删除节点数组配置行，先提示绑定影响并在确认后同步迁移绑定。

    Args: session, dashboard_id, payload, catalog, caller_id。
    """
    dashboard, state, node, node_bindings = await _load_row_target(
        session, dashboard_id, payload
    )
    previous_config = node.config_json or {}
    next_config = deepcopy(previous_config)
    items, field_spec = _resolve_target_array(
        node, next_config, payload.field_key, catalog
    )
    row_count_before = len(items)
    affected_index = _apply_array_mutation(items, field_spec, payload)
    impacts, remap_plan, dropped_twin_ids, regular_rewrite = (
        _evaluate_binding_impacts(
            node,
            node_bindings,
            (previous_config, next_config),
            payload,
            affected_index,
            catalog,
        )
    )
    dropped_impacts = [item for item in impacts if item.impact == "dropped"]
    _check_confirmation_guard(payload, dropped_impacts)
    saved_version = (
        None
        if state is None
        else await _persist_row_mutation(
            session,
            dashboard,
            state,
            node,
            next_config,
            (node_bindings, remap_plan, dropped_twin_ids, regular_rewrite),
            caller_id,
        )
    )
    return MutateConfigRowsOut(
        dashboard_id=dashboard.id,
        node_id=node.id,
        field_key=payload.field_key,
        action=payload.action,
        current_version=dashboard.row_version,
        saved_version=saved_version,
        is_dry_run=payload.is_dry_run,
        is_requires_confirmation=bool(dropped_impacts),
        row_count_before=row_count_before,
        row_count_after=len(items),
        affected_index=affected_index,
        affected_bindings=impacts,
        warnings=_row_warnings(impacts, len(dropped_impacts)),
    )
