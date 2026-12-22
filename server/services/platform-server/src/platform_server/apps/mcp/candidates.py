"""在已授权读取的文档副本上验证和预演局部或全量候选修改（含 DT-11）。"""

from __future__ import annotations

import uuid
from copy import deepcopy
from dataclasses import dataclass
from typing import Annotated, Any, Literal, cast

from pydantic import Field, JsonValue, model_validator

from platform_server.apps.dashboard.services.binding_remap import (
    apply_doc_binding_remap,
    plan_binding_remap,
    snapshots_from_dicts,
)
from platform_server.apps.dashboard.services.candidate_check import (
    CandidateDashboardPatch,
)
from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
)
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.apps.dashboard.services.node_edits import (
    EditBatch,
    NodeEdit,
)
from platform_server.apps.mcp.feedback import InputIssue
from platform_server.apps.mcp.gateway import Arguments

CandidateSourceKind = Literal[
    "opcua", "static", "computed", "archive", "dataset"
]  # 候选绑定支持的来源类型枚举

_PREVIEW_UUID_NS = uuid.UUID(
    "6ba7b810-9dad-11d1-80b4-00c04fd430c8"
)  # 确定性预览命名空间


class CandidateBindingSpec(Arguments):
    """定义全量候选预览中的单条绑定新增、覆盖或删除项。"""

    node_id: str = Field(
        min_length=1,
        max_length=128,
        description="目标节点 UUID 或本次新增节点的 temp_id。",
    )
    field_key: str = Field(
        min_length=1, max_length=128, description="目标数据绑定槽键。"
    )
    action: Literal["upsert", "delete"] = Field(
        default="upsert", description="upsert 新增或替换绑定，delete 移除绑定。"
    )
    source_kind: CandidateSourceKind = Field(
        default="opcua", description="绑定来源类型。"
    )
    node_key: str | None = Field(default=None, max_length=256)
    static_value_json: JsonValue | None = None
    compute_json: dict[str, Any] | None = None
    detail_json: dict[str, Any] | None = None
    transform_json: dict[str, Any] | None = None


class CandidateAddNode(Arguments):
    """定义全量候选预览中临时新增的外层或容器内节点。"""

    temp_id: str = Field(
        min_length=1,
        max_length=64,
        description="候选内稳定的临时标识，供联动与绑定引用。",
    )
    id: uuid.UUID | None = Field(
        default=None, strict=False, description="可选显式指定预览 UUID。"
    )
    parent_id: str | None = Field(
        default=None,
        max_length=128,
        description="可选父容器 UUID 或同批新增节点的 temp_id。",
    )
    client_key: str | None = Field(default=None, max_length=128)
    module_type: str = Field(min_length=1, max_length=64)
    pos_x: int = Field(default=0, alias="x")
    pos_y: int = Field(default=0, alias="y")
    width: int = Field(default=320, ge=1, alias="w")
    height: int = Field(default=200, ge=1, alias="h")
    z_index: int | None = None
    is_visible: bool = True
    config_json: dict[str, Any] = Field(default_factory=dict[str, Any])
    bindings: list[CandidateBindingSpec] = Field(
        default_factory=list[CandidateBindingSpec], max_length=100
    )


class FullCandidate(Arguments):
    """定义单次预演完整候选画面所需的增删改节点、改绑、主题与联动补丁。"""

    expected_version: int = Field(
        ge=1, le=2_147_483_647, description="基础大屏版本号。"
    )
    dashboard: CandidateDashboardPatch | None = Field(
        default=None,
        description=(
            "可选大屏元数据、画布尺寸、theme_json 主题与 chrome_json 补丁。"
        ),
    )
    edits: list[NodeEdit] = Field(
        default_factory=list[NodeEdit],
        max_length=100,
        description="对既有节点的配置、几何或 2D 局部修改列表。",
    )
    add_nodes: list[CandidateAddNode] = Field(
        default_factory=list[CandidateAddNode],
        max_length=100,
        description="候选画面中临时新增的外层或容器内节点。",
    )
    remove_node_ids: list[Annotated[uuid.UUID, Field(strict=False)]] = Field(
        default_factory=list[uuid.UUID],
        max_length=100,
        description="候选画面中临时删除的节点 UUID（连同其子树）。",
    )
    binding_changes: list[CandidateBindingSpec] = Field(
        default_factory=list[CandidateBindingSpec],
        max_length=200,
        description="候选画面中对既有或新增节点的绑定新增、替换或删除。",
    )

    @model_validator(mode="after")
    def _require_non_empty(self) -> FullCandidate:
        """要求全量候选至少声明一项变更内容。"""
        if not (
            self.dashboard
            or self.edits
            or self.add_nodes
            or self.remove_node_ids
            or self.binding_changes
        ):
            raise ValueError("candidate 至少需要包含一项大屏、节点或绑定变更")
        return self


@dataclass(frozen=True)
class FullCandidateResult:
    """封装全量候选内存预演后的文档副本、变更摘要与警告信息。"""

    document: dict[str, Any]
    diff: list[dict[str, object]]
    change_summary: dict[str, object]
    warnings: list[str]
    binding_remaps: list[object]
    impacts: list[object]


def candidate(
    document: dict[str, Any], batch: EditBatch, catalog: ModuleCatalog
) -> tuple[dict[str, Any], list[dict[str, object]]]:
    """校验版本并将编辑批次与绑定重映射应用到文档副本。

    Args: document, batch, catalog。
    """
    if batch.expected_version != document["row_version"]:
        raise InputIssue(
            "changes.expected_version",
            f"当前版本 {document['row_version']}，请先重读结构",
            "version_conflict",
        )
    result = deepcopy(document)
    diff = _apply_node_edits_in_memory(result, batch.edits, catalog, "changes")
    return result, diff


def _apply_node_edits_in_memory(
    result: dict[str, Any],
    edits: list[NodeEdit],
    catalog: ModuleCatalog,
    prefix: str,
) -> list[dict[str, object]]:
    """在内存文档副本上执行节点局部配置、几何与绑定重映射编辑。

    Args: result, edits, catalog, prefix。
    """
    nodes = {str(node["id"]): node for node in result["nodes"]}
    diff: list[dict[str, object]] = []
    for edit in edits:
        node = nodes.get(str(edit.node_id))
        if node is None:
            raise InputIssue(
                f"{prefix}.edits.node_id", "目标不在此大屏", "not_found"
            )
        previous_config = node["config_json"]
        updated_config, delta = apply_config_edit(
            previous_config, edit, node["module_type"], catalog
        )
        raw_bindings = node.get("bindings")
        bindings = (
            cast(list[dict[str, Any]], raw_bindings)
            if isinstance(raw_bindings, list)
            else []
        )
        remap_plan = plan_binding_remap(
            node["module_type"],
            previous_config,
            updated_config,
            snapshots_from_dicts(bindings),
        )
        node["config_json"] = updated_config
        if remap_plan.has_changes:
            apply_doc_binding_remap(bindings, remap_plan)
        for key, value in edit.geometry.model_dump(
            exclude_none=True, by_alias=True
        ).items():
            delta[key] = {"before": node.get(key), "after": value}
            node[key] = value
        entry: dict[str, object] = {"node_id": node["id"], "changes": delta}
        impacts = [
            change["impact"] for change in delta.values() if "impact" in change
        ]
        if impacts:
            entry["impact"] = impacts
        if remap_plan.has_changes:
            entry["binding_remaps"] = remap_plan.to_dicts()
        diff.append(entry)
    return diff


def _apply_dashboard_patch(
    result: dict[str, Any], patch: CandidateDashboardPatch | None
) -> list[str]:
    """在内存文档副本上合并大屏元数据、主题与外观联动配置。

    Args: result, patch。
    """
    if patch is None:
        return []
    changed_fields: list[str] = []
    for field_name, value in patch.model_dump(exclude_unset=True).items():
        if value is not None or field_name == "description":
            result[field_name] = deepcopy(value)
            changed_fields.append(field_name)
    return changed_fields


def _remove_nodes_with_descendants(
    result: dict[str, Any], remove_ids: list[uuid.UUID]
) -> list[str]:
    """从内存文档副本级联删除指定节点及其全部后代节点。

    Args: result, remove_ids。
    """
    if not remove_ids:
        return []
    all_nodes = cast(list[dict[str, Any]], result["nodes"])
    existing_ids = {str(node["id"]) for node in all_nodes}
    to_remove: set[str] = set()
    for node_id in remove_ids:
        text_id = str(node_id)
        if text_id not in existing_ids:
            raise InputIssue(
                "candidate.remove_node_ids",
                f"待删除节点不在当前大屏内：{text_id}",
                "not_found",
            )
        to_remove.add(text_id)
    expanded = True
    while expanded:
        expanded = False
        for node in all_nodes:
            parent_id = node.get("parent_id")
            node_key_id = str(node["id"])
            if (
                parent_id is not None
                and str(parent_id) in to_remove
                and node_key_id not in to_remove
            ):
                to_remove.add(node_key_id)
                expanded = True
    result["nodes"] = [
        node for node in all_nodes if str(node["id"]) not in to_remove
    ]
    return sorted(to_remove)


def _binding_doc_from_spec(
    node_id: str, spec: CandidateBindingSpec
) -> dict[str, Any]:
    """将候选绑定变更项转为文档节点内嵌的绑定字典结构。Args: node_id, spec。"""
    return {
        "id": str(uuid.uuid5(_PREVIEW_UUID_NS, f"{node_id}:{spec.field_key}")),
        "node_id": node_id,
        "field_key": spec.field_key,
        "source_kind": spec.source_kind,
        "node_key": spec.node_key,
        "static_value_json": deepcopy(spec.static_value_json),
        "compute_json": deepcopy(spec.compute_json),
        "detail_json": deepcopy(spec.detail_json),
        "transform_json": deepcopy(spec.transform_json),
    }


def _add_candidate_nodes(
    result: dict[str, Any],
    add_nodes: list[CandidateAddNode],
    catalog: ModuleCatalog,
) -> tuple[list[str], dict[str, str]]:
    """向内存文档副本追加临时新节点并返回新增 ID 列表及 temp_id 映射。

    Args: result, add_nodes, catalog。
    """
    all_nodes = cast(list[dict[str, Any]], result["nodes"])
    temp_map: dict[str, str] = {}
    for spec in add_nodes:
        if catalog.find(spec.module_type) is None:
            raise InputIssue(
                "candidate.add_nodes.module_type",
                f"未知模块类型：{spec.module_type}",
                "invalid_module",
            )
        assigned = (
            str(spec.id)
            if spec.id is not None
            else str(uuid.uuid5(_PREVIEW_UUID_NS, spec.temp_id))
        )
        temp_map[spec.temp_id] = assigned
    known_ids = {str(node["id"]) for node in all_nodes} | set(temp_map.values())
    max_z = max(
        (int(node.get("z_index") or 0) for node in all_nodes), default=0
    )
    added_ids: list[str] = []
    for index, spec in enumerate(add_nodes):
        assigned = temp_map[spec.temp_id]
        resolved_parent = (
            temp_map.get(spec.parent_id, spec.parent_id)
            if spec.parent_id is not None
            else None
        )
        if resolved_parent is not None and resolved_parent not in known_ids:
            raise InputIssue(
                "candidate.add_nodes.parent_id",
                f"父容器不存在：{spec.parent_id}",
                "not_found",
            )
        node_bindings = [
            _binding_doc_from_spec(assigned, binding)
            for binding in spec.bindings
            if binding.action == "upsert"
        ]
        all_nodes.append(
            {
                "id": assigned,
                "dashboard_id": result["id"],
                "parent_id": resolved_parent,
                "client_key": spec.client_key,
                "module_type": spec.module_type,
                "x": spec.pos_x,
                "y": spec.pos_y,
                "w": spec.width,
                "h": spec.height,
                "z_index": (
                    spec.z_index
                    if spec.z_index is not None
                    else max_z + index + 1
                ),
                "is_visible": spec.is_visible,
                "config_json": deepcopy(spec.config_json),
                "bindings": node_bindings,
            }
        )
        added_ids.append(assigned)
    return added_ids, temp_map


def _apply_binding_changes(
    result: dict[str, Any],
    changes: list[CandidateBindingSpec],
    temp_map: dict[str, str],
) -> list[dict[str, str]]:
    """在内存文档副本上执行候选绑定增改删并返回变更摘要。

    Args: result, changes, temp_map。
    """
    nodes = {str(node["id"]): node for node in result["nodes"]}
    summary: list[dict[str, str]] = []
    for spec in changes:
        resolved_id = temp_map.get(spec.node_id, spec.node_id)
        node = nodes.get(resolved_id)
        if node is None:
            raise InputIssue(
                "candidate.binding_changes.node_id",
                f"绑定目标节点不在候选画布内：{spec.node_id}",
                "not_found",
            )
        raw_bindings = node.get("bindings")
        bindings = (
            cast(list[dict[str, Any]], raw_bindings)
            if isinstance(raw_bindings, list)
            else []
        )
        node["bindings"] = bindings
        existing_index = next(
            (
                index
                for index, item in enumerate(bindings)
                if item.get("field_key") == spec.field_key
            ),
            None,
        )
        if spec.action == "delete":
            if existing_index is not None:
                bindings.pop(existing_index)
                summary.append(
                    {
                        "node_id": resolved_id,
                        "field_key": spec.field_key,
                        "action": "deleted",
                    }
                )
        else:
            record = _binding_doc_from_spec(resolved_id, spec)
            if existing_index is not None:
                bindings[existing_index] = record
                action_label = "updated"
            else:
                bindings.append(record)
                action_label = "added"
            summary.append(
                {
                    "node_id": resolved_id,
                    "field_key": spec.field_key,
                    "action": action_label,
                }
            )
    return summary


def _interaction_warnings(chrome: object, node_ids: set[str]) -> list[str]:
    """检查候选联动规则中的悬空源节点或目标节点引用。Args: chrome, node_ids。"""
    if not isinstance(chrome, dict):
        return []
    raw_rules = cast(dict[str, Any], chrome).get("interactions")
    if not isinstance(raw_rules, list):
        return []
    warnings: list[str] = []
    for index, raw_rule in enumerate(cast(list[object], raw_rules)):
        if not isinstance(raw_rule, dict):
            continue
        rule = cast(dict[str, Any], raw_rule)
        source = rule.get("source")
        source_id = (
            str(cast(dict[str, Any], source).get("nodeId") or "")
            if isinstance(source, dict)
            else ""
        )
        if source_id and source_id not in node_ids:
            warnings.append(
                f"联动规则[{index}]源节点不在候选画布内：{source_id}"
            )
        action = rule.get("action")
        raw_targets = (
            cast(dict[str, Any], action).get("targets")
            if isinstance(action, dict)
            else None
        )
        if isinstance(raw_targets, list):
            warnings.extend(
                f"联动规则[{index}]目标节点不在候选画布内：{target_id}"
                for target_id in cast(list[object], raw_targets)
                if str(target_id) not in node_ids
            )
    return warnings


def _collect_candidate_warnings(
    result: dict[str, Any], impacts: list[object]
) -> list[str]:
    """检查候选文档的画布越界、悬空联动引用与多设备样式影响警告。

    Args: result, impacts。
    """
    warnings: list[str] = []
    design_w = int(result.get("design_width") or 1920)
    design_h = int(result.get("design_height") or 1080)
    node_ids = {str(node["id"]) for node in result["nodes"]}
    for node in result["nodes"]:
        if node.get("parent_id") is not None:
            continue
        pos_x, pos_y = int(node.get("x") or 0), int(node.get("y") or 0)
        width, height = int(node.get("w") or 0), int(node.get("h") or 0)
        if (
            pos_x < 0
            or pos_y < 0
            or pos_x + width > design_w
            or pos_y + height > design_h
        ):
            warnings.append(f"顶层节点 {node['id']} 超出画布设计边界")
    warnings.extend(_interaction_warnings(result.get("chrome_json"), node_ids))
    for impact in impacts:
        if (
            isinstance(impact, dict)
            and int(
                cast(dict[str, Any], impact).get("affected_node_count") or 0
            )
            > 1
        ):
            style_id = cast(dict[str, Any], impact).get("style_id")
            count = cast(dict[str, Any], impact).get("affected_node_count")
            warnings.append(
                f"共享 2D 样式 {style_id} 修改将影响 {count} 台设备"
            )
    return warnings


def apply_full_candidate(
    document: dict[str, Any],
    spec: FullCandidate,
    catalog: ModuleCatalog,
) -> FullCandidateResult:
    """在内存文档副本上一次应用完整候选变更并返回摘要与警告，严禁落库。

    Args: document, spec, catalog。
    """
    if spec.expected_version != document["row_version"]:
        raise InputIssue(
            "candidate.expected_version",
            f"当前版本 {document['row_version']}，请先重读结构",
            "version_conflict",
        )
    result = deepcopy(document)
    metadata_fields = _apply_dashboard_patch(result, spec.dashboard)
    removed_ids = _remove_nodes_with_descendants(result, spec.remove_node_ids)
    diff = _apply_node_edits_in_memory(result, spec.edits, catalog, "candidate")
    added_ids, temp_map = _add_candidate_nodes(result, spec.add_nodes, catalog)
    binding_summary = _apply_binding_changes(
        result, spec.binding_changes, temp_map
    )
    remaps: list[object] = []
    impacts: list[object] = []
    for item in diff:
        raw_remaps = item.get("binding_remaps")
        if isinstance(raw_remaps, list):
            remaps.extend(cast(list[object], raw_remaps))
        raw_impacts = item.get("impact")
        if isinstance(raw_impacts, list):
            impacts.extend(cast(list[object], raw_impacts))
    warnings = _collect_candidate_warnings(result, impacts)
    return FullCandidateResult(
        document=result,
        diff=diff,
        change_summary={
            "added_nodes": added_ids,
            "removed_nodes": removed_ids,
            "updated_nodes": [str(item["node_id"]) for item in diff],
            "binding_changes": binding_summary,
            "metadata_fields": metadata_fields,
        },
        warnings=warnings,
        binding_remaps=remaps,
        impacts=impacts,
    )
