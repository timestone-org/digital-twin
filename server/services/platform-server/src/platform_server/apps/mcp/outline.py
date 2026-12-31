"""在轻量投影中按类型、稳定名称及画布象限定位节点。"""

from typing import Any

from platform_server.apps.mcp.gateway import Execute


def select_nodes(document: dict[str, Any], args: Execute) -> dict[str, Any]:
    """按模块类型、稳定键与画布象限筛选节点。Args: document, args。"""
    items = document["nodes"]
    by_id = {n["id"]: n for n in items}

    def quadrant(node: dict[str, Any]) -> str:
        """计算节点中心所在的画布象限。Args: node。"""
        left, top = node["x"] + node["w"] / 2, node["y"] + node["h"] / 2
        seen = {node["id"]}
        while parent := by_id.get(node["parent_id"]):
            if parent["id"] in seen:
                break
            seen.add(parent["id"])
            left += parent["x"]
            top += parent["y"]
            node = parent
        return (
            ("top" if top < document["design_height"] / 2 else "bottom")
            + "-"
            + ("left" if left < document["design_width"] / 2 else "right")
        )

    return {
        **document,
        "total_nodes": len(items),
        "nodes": [
            n
            for n in items
            if (not args.module_type or n["module_type"] == args.module_type)
            and (not args.client_key or n["client_key"] == args.client_key)
            and (not args.region or quadrant(n) == args.region)
        ],
    }
