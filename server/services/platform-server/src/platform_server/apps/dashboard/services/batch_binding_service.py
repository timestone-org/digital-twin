"""提供大屏批量绑点稳定身份规划与整批原子提交服务（DT-06）。"""

from __future__ import annotations

import uuid
from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any, cast

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import FieldError, ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.collect.services.point_catalog import (
    DatabasePointCatalog,
    PointSpec,
    read_point_specs,
)
from platform_server.apps.dashboard.crud import binding_crud
from platform_server.apps.dashboard.models import (
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.batch_bindings import (
    BatchBindingApplyIn,
    BatchBindingApplyOut,
    BatchBindingPlanIn,
    BatchBindingPlanOut,
    BatchBindingTargetIn,
    BindingCandidateIn,
)
from platform_server.apps.dashboard.services.batch_binding_planner import (
    PlanContext,
    PreResolvedItem,
    ResolvedBindingItem,
    entity_rows_for_node,
    evaluate_binding_item,
    expand_copy_items,
    lookup_datasets,
    match_candidate,
    resolve_target_field_key,
)
from platform_server.apps.dashboard.services.binding_rows import EntitySlotRow
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    require_dashboard,
    require_version,
)
from platform_server.apps.dashboard.services.drafts import (
    BindingDraft,
    binding_draft_of,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
    node_drafts,
    record_snapshot,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
    collect_issues,
    raise_if_invalid,
)


def _prescan_items(
    items: Sequence[BatchBindingTargetIn],
    nodes_by_id: Mapping[uuid.UUID, DashboardNode],
    candidates: Sequence[BindingCandidateIn],
) -> tuple[
    list[PreResolvedItem | None],
    list[tuple[uuid.UUID, str]],
    frozenset[str],
    list[str],
]:
    """预扫描批量绑点条目，按节点缓存实体行表并产出可复用的解析匹配结果。

    Args: items, nodes_by_id, candidates。
    """
    entity_rows_cache: dict[uuid.UUID, list[EntitySlotRow]] = {}
    pre_resolved: list[PreResolvedItem | None] = []
    resolved_keys: list[tuple[uuid.UUID, str]] = []
    candidate_point_keys: set[str] = set()
    candidate_dataset_keys: list[str] = []
    for item in items:
        node = nodes_by_id.get(item.node_id)
        if node is None:
            pre_resolved.append(None)
            continue
        rows: list[EntitySlotRow] | None = None
        if not item.field_key:
            rows = entity_rows_cache.get(node.id)
            if rows is None:
                rows = entity_rows_for_node(node)
                entity_rows_cache[node.id] = rows
        field_key, entity_id, entity_slot = resolve_target_field_key(
            node, item, entity_rows=rows
        )
        if field_key is None:
            pre_resolved.append(
                PreResolvedItem(
                    field_key=None,
                    entity_id=entity_id,
                    entity_slot=entity_slot,
                    outcome=None,
                )
            )
            continue
        resolved_keys.append((item.node_id, field_key))
        outcome = match_candidate(item, candidates, entity_id, entity_slot)
        if outcome.node_key:
            candidate_point_keys.add(outcome.node_key)
        if outcome.dataset_key:
            candidate_dataset_keys.append(outcome.dataset_key)
        pre_resolved.append(
            PreResolvedItem(
                field_key=field_key,
                entity_id=entity_id,
                entity_slot=entity_slot,
                outcome=outcome,
            )
        )
    return (
        pre_resolved,
        resolved_keys,
        frozenset(candidate_point_keys),
        candidate_dataset_keys,
    )


async def _load_point_catalog_data(
    session: AsyncSession,
    context: ValidationContext,
    candidate_point_keys: frozenset[str],
) -> tuple[frozenset[str], dict[str, PointSpec]]:
    """批量读取候选点位存在性与元数据，数据库目录场景复用单次查询。

    Args: session, context, candidate_point_keys。
    """
    if not candidate_point_keys:
        return frozenset(), {}
    sorted_keys = sorted(candidate_point_keys)
    if isinstance(context.points, DatabasePointCatalog):
        point_specs = await read_point_specs(session, sorted_keys)
        return frozenset(point_specs), point_specs
    known_points = await context.points.known_node_keys(candidate_point_keys)
    try:
        point_specs = await read_point_specs(session, sorted_keys)
    except SQLAlchemyError:
        point_specs = {}
    return known_points, point_specs


async def _plan_internal(
    session: AsyncSession,
    *,
    state: DashboardState,
    payload: BatchBindingPlanIn,
    context: ValidationContext,
) -> list[ResolvedBindingItem]:
    """执行批量绑点内部规划并返回逐行评估与写入负载。

    Args: session, state, payload, context。
    """
    nodes_by_id = {node.id: node for node in state.nodes}
    existing_by_slot = {
        (binding.node_id, binding.field_key): binding
        for binding in state.bindings
    }
    items = list(payload.items)
    prefixed_errors: list[ResolvedBindingItem] = []
    if payload.copy_from is not None:
        copied, copy_error = expand_copy_items(
            payload.copy_from, nodes_by_id, state
        )
        items.extend(copied)
        if copy_error is not None:
            prefixed_errors.append(copy_error)
    (
        pre_resolved,
        resolved_keys,
        candidate_point_keys,
        candidate_dataset_keys,
    ) = _prescan_items(items, nodes_by_id, payload.candidates)
    counts = Counter(resolved_keys)
    known_points, point_specs = await _load_point_catalog_data(
        session, context, candidate_point_keys
    )
    dataset_columns = await lookup_datasets(session, candidate_dataset_keys)
    plan_context = PlanContext(
        nodes_by_id=nodes_by_id,
        existing_by_slot=existing_by_slot,
        duplicate_slots=frozenset(
            slot for slot, count in counts.items() if count > 1
        ),
        candidates=payload.candidates,
        point_specs=point_specs,
        known_points=known_points,
        dataset_columns=dataset_columns,
        should_overwrite=payload.should_overwrite,
        should_skip_existing=payload.should_skip_existing,
    )
    offset = len(prefixed_errors)
    return [
        *prefixed_errors,
        *(
            evaluate_binding_item(
                offset + index,
                item,
                plan_context,
                pre_resolved=pre_resolved[index],
            )
            for index, item in enumerate(items)
        ),
    ]


async def plan_batch_bindings(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: BatchBindingPlanIn,
    context: ValidationContext,
) -> BatchBindingPlanOut:
    """只读预演批量绑点与复制绑定计划，返回唯一匹配与各类冲突明细。

    Args: session, dashboard_id, payload, context。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    state = await load_state(session, dashboard.id)
    resolved = await _plan_internal(
        session, state=state, payload=payload, context=context
    )
    rows = [item.row for item in resolved]
    ready_count = sum(1 for row in rows if row.status == "unique_match")
    conflict_count = sum(1 for row in rows if row.status == "conflict_existing")
    error_count = len(rows) - ready_count - conflict_count
    is_applicable = (
        ready_count > 0
        and error_count == 0
        and all(row.action != "block" for row in rows)
    )
    return BatchBindingPlanOut(
        dashboard_id=dashboard.id,
        current_version=dashboard.row_version,
        is_applicable=is_applicable,
        ready_count=ready_count,
        conflict_count=conflict_count,
        error_count=error_count,
        rows=rows,
    )


def _merge_binding_drafts(
    state: DashboardState, writable: Sequence[ResolvedBindingItem]
) -> list[BindingDraft]:
    """将待写入绑点合并进当前绑定草稿表用于全量规则校验。

    Args: state, writable。
    """
    draft_map: dict[tuple[uuid.UUID, str], BindingDraft] = {
        (binding.node_id, binding.field_key): binding_draft_of(
            binding, field_path=f"bindings[{binding.id}]"
        )
        for binding in state.bindings
    }
    for item in writable:
        if (
            item.target_node_id is None
            or item.field_key is None
            or item.payload is None
        ):
            continue
        draft_map[(item.target_node_id, item.field_key)] = BindingDraft(
            node_id=item.target_node_id,
            field_key=item.field_key,
            source_kind=str(item.payload["source_kind"]),
            field_path=f"items[{item.row.index}]",
            node_key=cast(str | None, item.payload["node_key"]),
            compute_json=cast(
                dict[str, Any] | None, item.payload["compute_json"]
            ),
            detail_json=cast(
                dict[str, Any] | None, item.payload["detail_json"]
            ),
            static_value_json=item.payload["static_value_json"],
            has_static_value=item.payload["static_value_json"] is not None,
            should_check_compute_details=True,
        )
    return list(draft_map.values())


def _persist_bindings(
    session: AsyncSession,
    state: DashboardState,
    writable: Sequence[ResolvedBindingItem],
) -> tuple[int, int]:
    """按槽位将已通过校验的绑定批量落库并返回新增与更新计数。

    Args: session, state, writable。
    """
    existing_by_slot = {
        (binding.node_id, binding.field_key): binding
        for binding in state.bindings
    }
    created_count = 0
    updated_count = 0
    for item in writable:
        if (
            item.target_node_id is None
            or item.field_key is None
            or item.payload is None
        ):
            continue
        existing = existing_by_slot.get((item.target_node_id, item.field_key))
        if existing is not None:
            binding_crud.apply_changes(existing, item.payload)
            updated_count += 1
        else:
            binding_crud.add(
                session,
                DashboardBinding(
                    id=uuid7(),
                    node_id=item.target_node_id,
                    field_key=item.field_key,
                    **item.payload,
                ),
            )
            created_count += 1
    return created_count, updated_count


async def apply_batch_bindings(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: BatchBindingApplyIn,
    context: ValidationContext,
    caller_id: uuid.UUID | None,
) -> BatchBindingApplyOut:
    """按期望版本整批原子提交绑点；任一行存在冲突或校验失败则整批回滚。

    Args: session, dashboard_id, payload, context, caller_id。
    """
    dashboard = await locked_dashboard(session, dashboard_id)
    require_version(dashboard, payload.expected_version)
    state = await load_state(session, dashboard.id)
    resolved = await _plan_internal(
        session, state=state, payload=payload, context=context
    )
    blocked = [item.row for item in resolved if item.row.action == "block"]
    if blocked:
        raise ValidationFailed(
            "批量绑点存在冲突或未解决项，整批未写入",
            details=tuple(
                FieldError(
                    field=f"items[{row.index}]",
                    code=row.status,
                    message=row.message,
                )
                for row in blocked
            ),
        )
    writable = [
        item for item in resolved if item.row.action in {"create", "update"}
    ]
    if not writable:
        raise ValidationFailed("未解析出任何待写入的绑定条目")
    raise_if_invalid(
        await collect_issues(
            nodes=node_drafts(state.nodes),
            bindings=_merge_binding_drafts(state, writable),
            context=context,
            session=session,
        )
    )
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_edit",
        label="批量绑点前自动备份",
        created_by=caller_id,
    )
    created_count, updated_count = _persist_bindings(session, state, writable)
    bump_version(dashboard)
    await session.flush()
    return BatchBindingApplyOut(
        dashboard_id=dashboard.id,
        saved_version=dashboard.row_version,
        created_count=created_count,
        updated_count=updated_count,
        rows=[item.row for item in resolved],
    )
