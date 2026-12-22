"""提供大屏联动交互的隔离只读分步验证服务（DT-13）。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dashboard.models import Dashboard
from platform_server.apps.dashboard.schemas.p2_runtime import (
    ActiveModalOut,
    InteractionNavOutcomeOut,
    InteractionStepIn,
    InteractionStepOut,
    InteractionVerifyOut,
    VerifyInteractionsIn,
)
from platform_server.apps.dashboard.services import candidate_check
from platform_server.apps.dashboard.services.dashboard_service import (
    require_dashboard,
)
from platform_server.apps.dashboard.services.state import (
    build_snapshot_document,
    load_state,
)
from platform_server.apps.dashboard.services.validation import ValidationContext

_BLOCKED_STEP_REASONS: dict[str, str] = {  # 隔离环境下禁止执行的非只读动作原因
    "external_url": "隔离交互验证禁止跳转到站外 URL",
    "write_point": "隔离交互验证禁止向现场点位下发写值",
    "mutate_business": "隔离交互验证禁止执行业务写入或状态变更",
}
_READONLY_RULE_ACTIONS = frozenset(  # 允许在隔离环境中模拟的只读联动动作
    {"show", "hide", "toggle", "setActive", "openModal", "closeModal"}
)
_NAV_RULE_ACTIONS = frozenset(  # 涉及跨屏跳转校验的联动动作
    {"navigate", "navigateByValue"}
)


@dataclass
class _SimState:
    """保存隔离交互仿真过程中的当前显隐、弹窗与初始基线状态。"""

    initial_visible: dict[str, bool]
    visible: dict[str, bool]
    rules: list[dict[str, Any]]
    active_modal: ActiveModalOut | None = None
    active_tabs: dict[str, str] = field(default_factory=dict[str, str])

    def is_restored(self) -> bool:
        """判断当前画面是否完全恢复至初始无弹窗且显隐一致状态。"""
        return (
            self.active_modal is None and self.visible == self.initial_visible
        )


def _extract_rules(chrome_json: Mapping[str, Any]) -> list[dict[str, Any]]:
    """提取大屏 chrome_json 中的有效联动规则列表。Args: chrome_json。"""
    raw = chrome_json.get("interactions")
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]


def _rule_matches(
    rule: Mapping[str, Any], node_id: str, event_name: str
) -> bool:
    """判断单条联动规则是否匹配指定源节点与事件名。

    Args: rule, node_id, event_name。
    """
    source = rule.get("source")
    if not isinstance(source, dict):
        return False
    typed = cast(dict[str, Any], source)
    return (
        str(typed.get("nodeId") or "") == node_id
        and str(typed.get("event") or "") == event_name
    )


def _apply_visibility(
    sim: _SimState, action_type: str, targets: Sequence[str]
) -> dict[str, bool]:
    """对目标节点集合执行显示、隐藏或切换可见性。

    Args: sim, action_type, targets。
    """
    changes: dict[str, bool] = {}
    for target_id in targets:
        if target_id not in sim.visible:
            continue
        if action_type == "show":
            next_state = True
        elif action_type == "hide":
            next_state = False
        else:
            next_state = not sim.visible[target_id]
        sim.visible[target_id] = next_state
        changes[target_id] = next_state
    return changes


def _apply_set_active(
    sim: _SimState, groups: Sequence[object], selected: str
) -> dict[str, bool]:
    """按选中页签值执行互斥分组显隐切换。Args: sim, groups, selected。"""
    desired: dict[str, bool] = {}
    for raw_group in groups:
        if not isinstance(raw_group, dict):
            continue
        group = cast(dict[str, Any], raw_group)
        group_value = str(group.get("value") or "")
        raw_targets = group.get("targets")
        if not isinstance(raw_targets, list):
            continue
        for item in cast(list[object], raw_targets):
            target_id = str(item)
            desired[target_id] = (
                group_value == selected or desired.get(target_id) is True
            )
    changes: dict[str, bool] = {}
    for target_id, is_vis in desired.items():
        if target_id in sim.visible:
            sim.visible[target_id] = is_vis
            changes[target_id] = is_vis
    return changes


def _string_list(raw: object) -> list[str]:
    """将 JSON 列表转换为字符串列表。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [str(item) for item in cast(list[object], raw) if item is not None]


def _resolve_nav_target(
    action: Mapping[str, Any], action_type: str, selected: str
) -> str | None:
    """从跳转类联动动作中解析目标大屏句柄或地址。

    Args: action, action_type, selected。
    """
    if action_type == "navigate":
        target = action.get("target")
        return str(target).strip() if isinstance(target, str) else ""
    routes = action.get("routes")
    if not isinstance(routes, list):
        return None
    for raw_route in cast(list[object], routes):
        if not isinstance(raw_route, dict):
            continue
        route = cast(dict[str, Any], raw_route)
        if str(route.get("value") or "") == selected:
            return str(route.get("target") or "").strip()
    return None


async def _check_nav_target(
    session: AsyncSession, handle: str
) -> tuple[InteractionNavOutcomeOut, str | None]:
    """只读核查跨屏跳转目标是否存在、已发布且非站外链接。

    Args: session, handle。
    """
    lowered = handle.lower()
    if lowered.startswith(("http://", "https://", "javascript:", "//")):
        return (
            InteractionNavOutcomeOut(
                target_handle=handle,
                is_published=False,
                is_allowed=False,
                reason="隔离交互验证禁止跳转到站外链接",
            ),
            "blocked",
        )
    if not handle:
        return (
            InteractionNavOutcomeOut(
                target_handle=handle,
                is_published=False,
                is_allowed=False,
                reason="跳转目标尚未配置",
            ),
            "target_missing",
        )
    target_row = await _find_target_dashboard(session, handle)
    if target_row is None:
        return (
            InteractionNavOutcomeOut(
                target_handle=handle,
                is_published=False,
                is_allowed=False,
                reason=f"找不到跳转目标大屏 {handle}",
            ),
            "target_missing",
        )
    is_pub = bool(target_row.is_public and target_row.public_token)
    if not is_pub:
        return (
            InteractionNavOutcomeOut(
                target_handle=handle,
                target_dashboard_id=target_row.id,
                is_published=False,
                is_allowed=False,
                reason=f"目标大屏「{target_row.name}」尚未发布",
            ),
            "target_unpublished",
        )
    return (
        InteractionNavOutcomeOut(
            target_handle=handle,
            target_dashboard_id=target_row.id,
            is_published=True,
            is_allowed=True,
            reason=f"目标大屏「{target_row.name}」已发布，允许隔离跨屏预览",
        ),
        None,
    )


async def _find_target_dashboard(
    session: AsyncSession, handle: str
) -> Dashboard | None:
    """按 UUID 或公开令牌只读查找目标大屏记录。Args: session, handle。"""
    parsed_id: uuid.UUID | None = None
    try:
        parsed_id = uuid.UUID(handle)
    except ValueError:
        parsed_id = None
    stmt = (
        select(Dashboard).where(Dashboard.id == parsed_id)
        if parsed_id is not None
        else select(Dashboard).where(Dashboard.public_token == handle)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def _execute_step(
    session: AsyncSession,
    sim: _SimState,
    step: InteractionStepIn,
    step_index: int,
) -> InteractionStepOut:
    """执行单个隔离交互步骤并产出状态迁移结果。

    Args: session, sim, step, step_index。
    """
    node_text = str(step.node_id) if step.node_id is not None else None
    if step.action in _BLOCKED_STEP_REASONS:
        return InteractionStepOut(
            step_index=step_index,
            action=step.action,
            node_id=node_text,
            status="blocked",
            active_modal=sim.active_modal,
            blocked_reason=_BLOCKED_STEP_REASONS[step.action],
            is_restored_to_initial=sim.is_restored(),
        )
    if step.action in {"press_escape", "close_modal"}:
        sim.active_modal = None
        return InteractionStepOut(
            step_index=step_index,
            action=step.action,
            node_id=node_text,
            status="ok",
            active_modal=None,
            is_restored_to_initial=sim.is_restored(),
        )
    return await _dispatch_node_event(session, sim, step, step_index, node_text)


async def _dispatch_node_event(
    session: AsyncSession,
    sim: _SimState,
    step: InteractionStepIn,
    step_index: int,
    node_text: str | None,
) -> InteractionStepOut:
    """按节点点击或选项切换事件分发匹配的联动规则。

    Args: session, sim, step, step_index, node_text。
    """
    event_name = "click" if step.action == "click_node" else "select"
    if node_text is None:
        return InteractionStepOut(
            step_index=step_index,
            action=step.action,
            status="no_rule",
            active_modal=sim.active_modal,
            blocked_reason="节点事件步骤缺少 node_id",
            is_restored_to_initial=sim.is_restored(),
        )
    matched = [
        rule for rule in sim.rules if _rule_matches(rule, node_text, event_name)
    ]
    if not matched:
        return InteractionStepOut(
            step_index=step_index,
            action=step.action,
            node_id=node_text,
            status="no_rule",
            active_modal=sim.active_modal,
            is_restored_to_initial=sim.is_restored(),
        )
    return await _apply_matched_rules(
        session, sim, step, step_index, node_text, matched
    )


async def _apply_matched_rules(
    session: AsyncSession,
    sim: _SimState,
    step: InteractionStepIn,
    step_index: int,
    node_text: str,
    matched: Sequence[Mapping[str, Any]],
) -> InteractionStepOut:
    """依次执行匹配到的联动规则并汇总显隐、弹窗、页签与跳转结果。

    Args: session, sim, step, step_index, node_text, matched。
    """
    selected = step.value or ""
    rule_ids: list[str] = []
    vis_changes: dict[str, bool] = {}
    nav_outcome: InteractionNavOutcomeOut | None = None
    step_status: Any = "ok"
    blocked_reason: str | None = None
    active_tab: str | None = None
    for rule in matched:
        rule_ids.append(str(rule.get("id") or ""))
        raw_action = rule.get("action")
        if not isinstance(raw_action, dict):
            continue
        action = cast(dict[str, Any], raw_action)
        action_type = str(action.get("type") or "")
        if action_type in _READONLY_RULE_ACTIONS:
            tab_hit = _run_readonly_action(
                sim, action, action_type, node_text, selected, vis_changes
            )
            if tab_hit is not None:
                active_tab = tab_hit
        elif action_type in _NAV_RULE_ACTIONS:
            handle = _resolve_nav_target(action, action_type, selected)
            if handle is not None:
                nav_outcome, nav_err = await _check_nav_target(session, handle)
                if nav_err is not None:
                    step_status = nav_err
                    blocked_reason = nav_outcome.reason
        else:
            step_status = "blocked"
            blocked_reason = f"隔离交互验证不支持非只读动作类型 {action_type}"
    return InteractionStepOut(
        step_index=step_index,
        action=step.action,
        node_id=node_text,
        status=step_status,
        matched_rule_ids=rule_ids,
        active_modal=sim.active_modal,
        visibility_changes=vis_changes,
        active_tab_value=active_tab,
        navigation=nav_outcome,
        blocked_reason=blocked_reason,
        is_restored_to_initial=sim.is_restored(),
    )


def _run_readonly_action(
    sim: _SimState,
    action: Mapping[str, Any],
    action_type: str,
    node_text: str,
    selected: str,
    vis_changes: dict[str, bool],
) -> str | None:
    """在仿真态上执行受支持的只读联动动作。

    Args: sim, action, action_type, node_text, selected, vis_changes。
    """
    if action_type == "openModal":
        target = str(action.get("target") or "")
        if target in sim.visible:
            sim.active_modal = ActiveModalOut(
                node_id=target, title=str(action.get("title") or "")
            )
        return None
    if action_type == "closeModal":
        sim.active_modal = None
        return None
    if action_type == "setActive":
        groups = action.get("groups")
        if isinstance(groups, list):
            vis_changes.update(
                _apply_set_active(sim, cast(list[object], groups), selected)
            )
        sim.active_tabs[node_text] = selected
        return selected
    vis_changes.update(
        _apply_visibility(sim, action_type, _string_list(action.get("targets")))
    )
    return None


async def verify_interactions(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: VerifyInteractionsIn,
    context: ValidationContext,
) -> InteractionVerifyOut:
    """在完全隔离环境中按步骤验证大屏只读交互、弹窗恢复与跨屏目标状态。

    Args: session, dashboard_id, payload, context。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    state = await load_state(session, dashboard.id)
    doc_source: Any = "saved_document"
    warnings: list[str] = []
    if payload.candidate is not None:
        doc_source = "candidate_in_memory"
        check_out = await candidate_check.check_candidate(
            session,
            dashboard_id=dashboard.id,
            payload=payload.candidate,
            context=context,
        )
        if not check_out.is_ready:
            warnings.append(
                f"候选修改存在 {len(check_out.blocking_issues)} 项阻断问题"
            )
        doc = _candidate_doc(dashboard, state, payload.candidate)
    else:
        doc = build_snapshot_document(dashboard, state)
    initial_vis = {
        str(node["id"]): bool(node.get("is_visible", True))
        for node in cast(list[dict[str, Any]], doc.get("nodes") or [])
    }
    sim = _SimState(
        initial_visible=dict(initial_vis),
        visible=dict(initial_vis),
        rules=_extract_rules(
            cast(dict[str, Any], doc.get("chrome_json") or {})
        ),
    )
    results: list[InteractionStepOut] = []
    for step_index, step in enumerate(payload.steps):
        results.append(await _execute_step(session, sim, step, step_index))
    blocked_count = sum(item.status == "blocked" for item in results)
    is_all_passed = all(item.status == "ok" for item in results)
    return InteractionVerifyOut(
        dashboard_id=dashboard.id,
        document_source=doc_source,
        base_version=dashboard.row_version,
        is_isolated=True,
        is_all_passed=is_all_passed,
        is_restored_to_initial=sim.is_restored(),
        blocked_count=blocked_count,
        steps=results,
        warnings=warnings,
    )


def _candidate_doc(
    dashboard: Dashboard, state: Any, candidate_in: Any
) -> dict[str, Any]:
    """将候选修改中的外观联动覆盖到内存快照文档，不写入数据库。

    Args: dashboard, state, candidate_in。
    """
    doc = build_snapshot_document(dashboard, state)
    patch = getattr(candidate_in, "dashboard", None)
    if patch is not None and getattr(patch, "chrome_json", None) is not None:
        doc["chrome_json"] = dict(patch.chrome_json)
    return doc
