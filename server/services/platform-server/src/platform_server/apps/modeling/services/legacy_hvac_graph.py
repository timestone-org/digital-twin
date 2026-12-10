"""把可编辑旧开机源的隐式筛选展开为独立节点，冻结运行继续按原图回放。"""

from platform_server.apps.modeling.errors import GraphInvalid
from platform_server.apps.modeling.operators.hvac_source import (
    EVENT_FILTER,
    EVENT_SOURCE,
    STARTUP_SOURCE,
)
from platform_server.apps.modeling.schemas.graph import (
    MAX_EDGES,
    MAX_NODES,
    GraphEdge,
    GraphNode,
    NodePosition,
    PipelineGraph,
)


def _fresh_id(prefix: str, occupied: set[str]) -> str:
    index = 1
    while f"{prefix}{index}" in occupied:
        index += 1
    found = f"{prefix}{index}"
    occupied.add(found)
    return found


def explicit_event_filters(graph: PipelineGraph) -> PipelineGraph:
    """展开旧源配置并保留连线、原节点 ID 和观察。Args: graph。"""
    count = sum(node.operator == STARTUP_SOURCE for node in graph.nodes)
    if not count:
        return graph
    if (
        len(graph.nodes) + count > MAX_NODES
        or len(graph.edges) + count > MAX_EDGES
    ):
        raise GraphInvalid("展开旧开机筛选将超过图容量，请拆分工作流")
    nodes: list[GraphNode] = []
    replacements: dict[str, str] = {}
    occupied = {n.id for n in graph.nodes} | {
        o.id for o in graph.observations or []
    }
    edge_ids = {e.id for e in graph.edges}
    links: list[GraphEdge] = []
    for n in graph.nodes:
        if n.operator != STARTUP_SOURCE:
            nodes.append(n)
            continue
        sid = _fresh_id("event_filter_", occupied)
        replacements[n.id] = sid
        nodes.extend(_expand_node(n, sid))
        links.append(
            GraphEdge(
                id=_fresh_id("events_to_filter_", edge_ids),
                from_node=n.id,
                from_port="frame",
                to_node=sid,
                to_port="frame",
            )
        )
    edges = [
        (
            e.model_copy(update={"from_node": replacements[e.from_node]})
            if e.from_node in replacements
            else e
        )
        for e in graph.edges
    ]
    return PipelineGraph.model_validate(
        {**graph.model_dump(), "nodes": nodes, "edges": [*links, *edges]}
    )


def _expand_node(n: GraphNode, sid: str) -> tuple[GraphNode, GraphNode]:
    config = {
        k: v
        for k, v in n.config.items()
        if k not in {"serial", "running_set", "feature_set", "row_limit"}
    }
    selected = {
        k: n.config[k] for k in ("serial", "running_set") if n.config.get(k)
    }
    selected["row_limit"] = n.config.get("row_limit", 5000)
    full = n.model_copy(update={"operator": EVENT_SOURCE, "config": config})
    gate = GraphNode(
        id=sid,
        operator=EVENT_FILTER,
        alias="开机训练样本筛选",
        config=selected,
        position=NodePosition(
            left=n.position.left + 220, top=n.position.top + 168
        ),
    )
    return full, gate
