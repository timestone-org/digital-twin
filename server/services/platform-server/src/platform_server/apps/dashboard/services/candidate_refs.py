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
from platform_server.apps.dashboard.services._dataset_primitives import (
    parse_dataset_key,
)
from platform_server.apps.dashboard.services._interaction_primitives import (
    INTERACTIONS_CHROME_KEY,
    parse_uuid,
)
from platform_server.apps.dashboard.services.candidate_rules import (
    inspect_interaction_rule,
)
from platform_server.apps.dashboard.services.drafts import BindingDraft
from platform_server.apps.dataset.services import record_read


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
        parsed = parse_dataset_key(raw, should_strip=True)
        if parsed is None:
            blocking.append(
                make_issue(
                    field_path,
                    "dataset_key_invalid",
                    f"台账键格式非法：{raw or '<空>'}",
                )
            )
            continue
        code, column = parsed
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
        parsed = parse_uuid(text)
        if parsed is None:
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
    node_id_texts: set[str],
    client_keys: set[str],
    blocking: list[CandidateIssueOut],
    target_dash_uuids: set[uuid.UUID],
    pending_checks: list[tuple[str, uuid.UUID]],
) -> CandidateInteractionRefOut:
    """核对单条联动规则中的本屏触发/目标节点与跨屏大屏引用。

    Args: index, rule, node_id_texts, client_keys, blocking,
        target_dash_uuids, pending_checks。
    """
    rule_path = f"chrome_json.interactions[{index}]"
    checked = inspect_interaction_rule(
        index, rule, node_ids=node_id_texts, client_keys=client_keys
    )
    if checked.has_source and checked.is_source_missing:
        blocking.append(
            make_issue(
                f"{rule_path}.source.nodeId",
                "interaction_source_node_not_found",
                f"联动触发节点不存在：{checked.source_ref or '<空>'}",
            )
        )
    for field_path, text in checked.missing_target_nodes:
        blocking.append(
            make_issue(
                field_path,
                "interaction_target_node_not_found",
                f"联动目标节点不存在：{text or '<空>'}",
            )
        )
    resolved_dashes = _parse_dashboard_targets(
        checked.dashboard_targets, blocking, target_dash_uuids, pending_checks
    )
    return CandidateInteractionRefOut(
        rule_index=index,
        action_type=checked.action_type,
        source_node_id=checked.source_ref,
        target_node_ids=list(checked.target_node_refs),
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
    raw_rules = chrome_json.get(INTERACTIONS_CHROME_KEY)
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
    node_id_texts = {str(node_id) for node_id in node_ids}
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
                node_id_texts=node_id_texts,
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
