"""核对大屏候选修改中的台账绑定键与联动规则节点/跨屏引用。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from platform_server.apps.dashboard.models import Dashboard
from platform_server.apps.dashboard.schemas.snapshot import (
    CandidateInteractionRefOut,
    CandidateIssueOut,
)
from platform_server.apps.dashboard.services.drafts import BindingDraft
from platform_server.apps.dataset.services import record_read

_DATASET_KEY_PARTS = 3  # 台账键分段数（ds:<code>:<column>）
_NODE_TARGET_ACTIONS = frozenset({"show", "hide", "toggle"})  # 节点显隐动作


def make_issue(
    field_path: str, code: str, message: str, *, severity: str = "blocking"
) -> CandidateIssueOut:
    """构造单条候选检查阻断项或提示项。

    Args: field_path, code, message, severity。
    """
    return CandidateIssueOut(
        severity="warning" if severity == "warning" else "blocking",
        field=field_path,
        code=code,
        message=message,
    )


async def check_dataset_bindings(
    session: AsyncSession,
    bindings: Sequence[BindingDraft],
    blocking: list[CandidateIssueOut],
    warnings: list[CandidateIssueOut],
) -> None:
    """核对候选绑定中所有台账键的格式、表存在性与列存在性。

    Args: session, bindings, blocking, warnings。
    """
    cache: dict[str, record_read.LatestByCode | None] = {}
    for binding in bindings:
        if binding.source_kind != "dataset":
            continue
        detail = binding.detail_json or {}
        raw = str(detail.get("dataset_key") or detail.get("datasetKey") or "")
        field_path = f"{binding.field_path}.detail_json.dataset_key"
        parts = raw.split(":")
        if (
            len(parts) != _DATASET_KEY_PARTS
            or parts[0] != "ds"
            or not parts[1].strip()
            or not parts[2].strip()
        ):
            blocking.append(
                make_issue(
                    field_path,
                    "dataset_key_invalid",
                    f"台账键格式非法：{raw or '<空>'}",
                )
            )
            continue
        code, column = parts[1].strip(), parts[2].strip()
        if code not in cache:
            try:
                cache[code] = await record_read.read_latest_by_code(
                    session, code=code
                )
            except (AppError, SQLAlchemyError):
                cache[code] = None
        latest = cache[code]
        if latest is None:
            blocking.append(
                make_issue(
                    field_path,
                    "dataset_table_not_found",
                    f"找不到台账表：{code}",
                )
            )
        elif column not in latest.column_keys:
            blocking.append(
                make_issue(
                    field_path,
                    "dataset_column_not_found",
                    f"台账 {code} 中不存在列：{column}",
                )
            )
        elif latest.ts is None:
            warnings.append(
                make_issue(
                    field_path,
                    "dataset_table_no_sample",
                    f"台账 {code} 当前尚无样本记录",
                    severity="warning",
                )
            )


def _node_ref_exists(
    raw: object, node_ids: set[uuid.UUID], client_keys: set[str]
) -> tuple[bool, str | None]:
    """判断联动节点引用是否命中候选节点集合。

    Args: raw, node_ids, client_keys。
    """
    if not isinstance(raw, str) or not raw.strip():
        return False, None
    text = raw.strip()
    if text in client_keys:
        return True, text
    try:
        return uuid.UUID(text) in node_ids, text
    except ValueError:
        return False, text


def _set_active_targets(
    action: Mapping[str, Any], path: str
) -> list[tuple[str, object]]:
    """提取 setActive 联动动作中各分组的目标节点列表。Args: action, path。"""
    groups = action.get("groups")
    if not isinstance(groups, list):
        return []
    found: list[tuple[str, object]] = []
    for group_index, group in enumerate(cast(list[object], groups)):
        raw_items = (
            cast(dict[str, Any], group).get("targets")
            if isinstance(group, dict)
            else None
        )
        if isinstance(raw_items, list):
            found.extend(
                (f"{path}.groups[{group_index}].targets[{t_index}]", item)
                for t_index, item in enumerate(cast(list[object], raw_items))
            )
    return found


def _collect_rule_targets(
    action: Mapping[str, Any], path: str
) -> tuple[list[tuple[str, object]], list[tuple[str, object]]]:
    """提取单条联动动作中的本屏节点目标与跨屏大屏目标列表。

    Args: action, path。
    """
    kind = str(action.get("type") or "")
    node_targets: list[tuple[str, object]] = []
    dash_targets: list[tuple[str, object]] = []
    if kind in _NODE_TARGET_ACTIONS:
        raw_targets = action.get("targets")
        items = (
            cast(list[object], raw_targets)
            if isinstance(raw_targets, list)
            else []
        )
        node_targets = [
            (f"{path}.targets[{i}]", v) for i, v in enumerate(items)
        ]
    elif kind == "setActive":
        node_targets = _set_active_targets(action, path)
    elif kind == "openModal":
        node_targets = [(f"{path}.target", action.get("target"))]
    elif kind == "navigate":
        dash_targets = [(f"{path}.target", action.get("target"))]
    elif kind == "navigateByValue":
        routes = action.get("routes")
        items = cast(list[object], routes) if isinstance(routes, list) else []
        dash_targets = [
            (
                f"{path}.routes[{index}].target",
                cast(dict[str, Any], route).get("target"),
            )
            for index, route in enumerate(items)
            if isinstance(route, dict)
        ]
    return node_targets, dash_targets


def _parse_dashboard_targets(
    dash_targets: Sequence[tuple[str, object]],
    blocking: list[CandidateIssueOut],
    target_dash_uuids: set[uuid.UUID],
    pending_checks: list[tuple[str, uuid.UUID]],
) -> list[str]:
    """校验跨屏跳转目标 UUID 格式并登记待查询的大屏集合。

    Args: dash_targets, blocking, target_dash_uuids, pending_checks。
    """
    resolved: list[str] = []
    for field_path, raw_target in dash_targets:
        if not isinstance(raw_target, str) or not raw_target.strip():
            blocking.append(
                make_issue(
                    field_path,
                    "navigate_target_invalid",
                    "跨屏跳转目标大屏 ID 不能为空",
                )
            )
            continue
        text = raw_target.strip()
        resolved.append(text)
        try:
            parsed = uuid.UUID(text)
        except ValueError:
            blocking.append(
                make_issue(
                    field_path,
                    "navigate_target_invalid",
                    f"跨屏跳转目标不是合法 UUID：{text}",
                )
            )
            continue
        target_dash_uuids.add(parsed)
        pending_checks.append((field_path, parsed))
    return resolved


def _check_single_interaction_rule(
    index: int,
    rule: Mapping[str, Any],
    *,
    node_ids: set[uuid.UUID],
    client_keys: set[str],
    blocking: list[CandidateIssueOut],
    target_dash_uuids: set[uuid.UUID],
    pending_checks: list[tuple[str, uuid.UUID]],
) -> CandidateInteractionRefOut:
    """核对单条联动规则中的本屏触发/目标节点与跨屏大屏引用。

    Args: index, rule, node_ids, client_keys, blocking, target_dash_uuids,
        pending_checks。
    """
    rule_path = f"chrome_json.interactions[{index}]"
    source_node_id: str | None = None
    source = rule.get("source")
    if isinstance(source, dict):
        is_hit, source_node_id = _node_ref_exists(
            cast(dict[str, Any], source).get("nodeId"), node_ids, client_keys
        )
        if not is_hit:
            blocking.append(
                make_issue(
                    f"{rule_path}.source.nodeId",
                    "interaction_source_node_not_found",
                    f"联动触发节点不存在：{source_node_id or '<空>'}",
                )
            )
    action = rule.get("action")
    action_body = (
        cast(dict[str, Any], action) if isinstance(action, dict) else {}
    )
    node_targets, dash_targets = _collect_rule_targets(
        action_body, f"{rule_path}.action"
    )
    resolved_nodes: list[str] = []
    for field_path, raw_target in node_targets:
        is_hit, text = _node_ref_exists(raw_target, node_ids, client_keys)
        if text is not None:
            resolved_nodes.append(text)
        if not is_hit:
            blocking.append(
                make_issue(
                    field_path,
                    "interaction_target_node_not_found",
                    f"联动目标节点不存在：{text or '<空>'}",
                )
            )
    resolved_dashes = _parse_dashboard_targets(
        dash_targets, blocking, target_dash_uuids, pending_checks
    )
    return CandidateInteractionRefOut(
        rule_index=index,
        action_type=str(action_body.get("type") or ""),
        source_node_id=source_node_id,
        target_node_ids=resolved_nodes,
        target_dashboard_ids=resolved_dashes,
    )


async def check_interactions(
    session: AsyncSession,
    *,
    chrome_json: Mapping[str, Any],
    node_ids: set[uuid.UUID],
    client_keys: set[str],
    blocking: list[CandidateIssueOut],
    warnings: list[CandidateIssueOut],
) -> list[CandidateInteractionRefOut]:
    """核对候选联动规则列表中的全部本屏与跨屏引用。

    Args: session, chrome_json, node_ids, client_keys, blocking, warnings。
    """
    raw_rules = chrome_json.get("interactions")
    if raw_rules is None:
        return []
    if not isinstance(raw_rules, list):
        blocking.append(
            make_issue(
                "chrome_json.interactions",
                "interaction_list_invalid",
                "chrome_json.interactions 必须为数组",
            )
        )
        return []
    refs: list[CandidateInteractionRefOut] = []
    target_dash_uuids: set[uuid.UUID] = set()
    pending_checks: list[tuple[str, uuid.UUID]] = []
    for index, raw_rule in enumerate(cast(list[object], raw_rules)):
        if not isinstance(raw_rule, dict):
            blocking.append(
                make_issue(
                    f"chrome_json.interactions[{index}]",
                    "interaction_rule_invalid",
                    "联动规则必须为对象",
                )
            )
            continue
        refs.append(
            _check_single_interaction_rule(
                index,
                cast(dict[str, Any], raw_rule),
                node_ids=node_ids,
                client_keys=client_keys,
                blocking=blocking,
                target_dash_uuids=target_dash_uuids,
                pending_checks=pending_checks,
            )
        )
    if target_dash_uuids:
        statement = select(Dashboard.id, Dashboard.is_public).where(
            Dashboard.id.in_(sorted(target_dash_uuids))
        )
        found = {
            row_id: bool(is_pub)
            for row_id, is_pub in (await session.execute(statement)).all()
        }
        for field_path, target_id in pending_checks:
            if target_id not in found:
                blocking.append(
                    make_issue(
                        field_path,
                        "navigate_target_not_found",
                        f"跳转目标大屏不存在：{target_id}",
                    )
                )
            elif not found[target_id]:
                warnings.append(
                    make_issue(
                        field_path,
                        "navigate_target_unpublished",
                        f"跳转目标大屏尚未公开发布：{target_id}",
                        severity="warning",
                    )
                )
    return refs
