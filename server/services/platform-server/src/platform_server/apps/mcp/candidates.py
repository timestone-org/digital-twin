"""在已授权读取的文档副本上验证和预演局部修改。"""

from copy import deepcopy
from typing import Any

from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
)
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.apps.dashboard.services.node_edits import EditBatch
from platform_server.apps.mcp.feedback import InputIssue


def candidate(
    document: dict[str, Any], batch: EditBatch, catalog: ModuleCatalog
) -> tuple[dict[str, Any], list[dict[str, object]]]:
    """校验版本并将编辑批次应用到文档副本。Args: document, batch, catalog。"""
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
        updated_config, delta = apply_config_edit(
            node["config_json"], edit, node["module_type"], catalog
        )
        node["config_json"] = updated_config
        for key, value in edit.geometry.model_dump(
            exclude_none=True, by_alias=True
        ).items():
            delta[key] = {"before": node[key], "after": value}
            node[key] = value
        diff.append({"node_id": node["id"], "changes": delta})
    return result, diff
