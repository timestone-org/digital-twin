"""在已授权读取的文档副本上验证和预演局部修改。"""

from copy import deepcopy
from typing import Any, cast

from platform_server.apps.dashboard.services.binding_remap import (
    apply_doc_binding_remap,
    plan_binding_remap,
    snapshots_from_dicts,
)
from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
)
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.apps.dashboard.services.node_edits import EditBatch
from platform_server.apps.mcp.feedback import InputIssue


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
    nodes = {n["id"]: n for n in result["nodes"]}
    diff: list[dict[str, object]] = []
    for edit in batch.edits:
        node = nodes.get(str(edit.node_id))
        if node is None:
            raise InputIssue(
                "changes.edits.node_id", "目标不在此大屏", "not_found"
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
            delta[key] = {"before": node[key], "after": value}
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
    return result, diff
