"""将旧开机源配置中的隐式筛选展开为独立节点，同时保留原图回放语义。"""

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
    """生成不与已有标识冲突的新节点或连线标识。Args: prefix, occupied。"""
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
    graph = _make_space(graph)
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
    """将单个旧开机源节点拆分为事件源节点和筛选节点。Args: n, sid。"""
    config = {
        k: v
        for k, v in n.config.items()
        if k not in {"serial", "running_set", "feature_set", "row_limit"}
    }
    selected = {
        k: n.config[k] for k in ("serial", "running_set") if n.config.get(k)
    }
    selected["row_limit"] = n.config.get("row_limit", 5000)
    full = n.model_copy(
        update={
            "operator": EVENT_SOURCE,
            "config": config,
            "position": n.position.model_copy(
                update={"left": n.position.left - 320}
            ),
        }
    )
    gate = GraphNode(
        id=sid,
        operator=EVENT_FILTER,
        alias="开机训练样本筛选",
        config=selected,
        position=n.position,
    )
    return full, gate


def _make_space(graph: PipelineGraph) -> PipelineGraph:
    """按旧源所在列预留一张卡片的水平间隔。Args: graph。"""
    columns = sorted(
        {n.position.left for n in graph.nodes if n.operator == STARTUP_SOURCE}
    )

    def shifted(point: NodePosition) -> NodePosition:
        """计算预留间隔后的节点或观察位置。Args: point。"""
        return point.model_copy(
            update={
                "left": point.left + 320 * sum(x <= point.left for x in columns)
            }
        )

    nodes = [
        n.model_copy(update={"position": shifted(n.position)})
        for n in graph.nodes
    ]
    observations = graph.observations
    if observations is not None:
        observations = [
            o.model_copy(update={"position": shifted(o.position)})
            for o in observations
        ]
    return graph.model_copy(
        update={"nodes": nodes, "observations": observations}
    )
