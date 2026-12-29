"""提供流水线图的拓扑排序、下游切分查找与列流推算能力。"""

from collections import defaultdict, deque
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, cast

from pydantic import ValidationError

from platform_server.apps.modeling.operators import (
    ColumnKeys,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    PredictionPostprocess,
    cached_model_json_schema,
    registry,
)
from platform_server.apps.modeling.protocols import TRAINED_MODEL_TASKS
from platform_server.apps.modeling.schemas.graph import GraphNode, PipelineGraph

SOURCE_COLUMNS_FIELD = "columns"  # 取数算子的列清单参数名
_TABLE_WIDGET = "table"  # 台账引用控件标记
_WIDGET_KEY = "x-dt-widget"  # 参数 schema 控件扩展键


def downstream_splits(
    graph: PipelineGraph, nodes: Mapping[str, GraphNode], start: str
) -> tuple[list[str], bool]:
    """查找节点下游切分节点并判断路径中是否会改变行数。

    Args: graph, nodes, start。
    """
    following = _following(graph)
    splits: list[str] = []
    seen = {start}
    parents: dict[str, list[str]] = defaultdict(list)
    queue = [(start, target) for target in following.get(start, ())]
    while queue:
        parent, current = queue.pop()
        parents[current].append(parent)
        if current in seen:
            continue
        seen.add(current)
        if registry.get(nodes[current].operator).PROVIDES_SPLIT_PLAN:
            splits.append(current)
            continue
        queue.extend((current, nxt) for nxt in following.get(current, ()))
    if not splits:
        return [], False
    on_path = _nodes_between(start, splits, parents)
    resized = any(
        registry.get(nodes[node_id].operator).CHANGES_ROW_COUNT
        for node_id in on_path
    )
    return sorted(splits), resized


def _nodes_between(
    start: str, splits: list[str], parents: Mapping[str, list[str]]
) -> set[str]:
    """收集起点与目标切分节点之间的中间节点。Args: start, splits, parents。"""
    intermediate: set[str] = set()
    walk = list(splits)
    visited = set(splits)
    while walk:
        current = walk.pop()
        for parent in parents.get(current, ()):
            if parent == start or parent in visited:
                continue
            visited.add(parent)
            intermediate.add(parent)
            walk.append(parent)
    return intermediate


def split_plan_of(
    graph: PipelineGraph, nodes: Mapping[str, GraphNode], start: str
) -> dict[str, object] | None:
    """获取节点下游唯一切分节点对应的切分参数。Args: graph, nodes, start。"""
    splits, _ = downstream_splits(graph, nodes, start)
    if len(splits) != 1:
        return None
    node = nodes[splits[0]]
    config = registry.get(node.operator).CONFIG_MODEL.model_validate(
        node.config
    )
    return config.model_dump()


@dataclass(frozen=True)
class NodeColumns:
    """单个节点各输入输出端口的静态列键集合。"""

    inputs: dict[str, ColumnKeys]
    outputs: dict[str, ColumnKeys]


@dataclass(frozen=True)
class ParsedNodeConfig:
    """保存单个节点的算子解析与配置校验结果。"""

    operator: type[OperatorBase[Any]] | None
    config: OperatorConfig | None
    error: ValidationError | None


class GraphAnalysis:
    """为同一张计算图提供不可变的单趟只读分析视图。"""

    __slots__ = (
        "_flow",
        "_graph",
        "_index_by_id",
        "_nodes",
        "_parsed",
        "_topo_order",
        "_walk_order",
    )

    def __init__(
        self,
        graph: PipelineGraph,
        *,
        nodes: Mapping[str, GraphNode] | None = None,
    ) -> None:
        """初始化图分析视图。Args: graph, nodes。"""
        self._graph = graph
        raw_nodes = graph.node_by_id() if nodes is None else nodes
        self._nodes: Mapping[str, GraphNode] = MappingProxyType(dict(raw_nodes))
        self._index_by_id: dict[str, int] = {
            node.id: index for index, node in enumerate(graph.nodes)
        }
        self._topo_order: tuple[str, ...] | None = None
        self._walk_order: tuple[str, ...] | None = None
        self._parsed: dict[int, ParsedNodeConfig] = {}
        self._flow: Mapping[str, NodeColumns] | None = None

    @property
    def graph(self) -> PipelineGraph:
        """返回关联的计算图对象。"""
        return self._graph

    @property
    def nodes(self) -> Mapping[str, GraphNode]:
        """返回只读的节点标识映射。"""
        return self._nodes

    @property
    def topo_order(self) -> tuple[str, ...]:
        """返回图的拓扑序节点标识元组。"""
        if self._topo_order is None:
            self._topo_order = tuple(topological_order(self._graph))
        return self._topo_order

    @property
    def walk_order(self) -> tuple[str, ...]:
        """返回数据流遍历顺序，成环时退回节点声明顺序。"""
        if self._walk_order is None:
            order = self.topo_order
            self._walk_order = (
                order
                if len(order) == len(self._graph.nodes)
                else tuple(node.id for node in self._graph.nodes)
            )
        return self._walk_order

    @property
    def flow(self) -> Mapping[str, NodeColumns]:
        """返回只读的整图端口列流推算结果。"""
        if self._flow is None:
            self._flow = MappingProxyType(
                column_flow(self._graph, self._nodes, analysis=self)
            )
        return self._flow

    def parsed_config(self, index: int) -> ParsedNodeConfig:
        """返回指定序号节点的配置校验结果。Args: index。"""
        cached = self._parsed.get(index)
        if cached is None:
            cached = _parse_node(self._graph.nodes[index])
            self._parsed[index] = cached
        return cached

    def parsed_config_for(self, node_id: str) -> ParsedNodeConfig:
        """返回指定节点标识对应的配置校验结果。Args: node_id。"""
        return self.parsed_config(self._index_by_id[node_id])

    def require_config(self, index: int) -> OperatorConfig:
        """返回指定序号节点的合法配置对象，不合法时抛出原异常。

        Args: index。
        """
        parsed = self.parsed_config(index)
        if parsed.config is not None:
            return parsed.config
        if parsed.error is not None:
            raise parsed.error
        return registry.get(
            self._graph.nodes[index].operator
        ).CONFIG_MODEL.model_validate(self._graph.nodes[index].config)


def _parse_node(node: GraphNode) -> ParsedNodeConfig:
    """解析单个节点的算子类型并校验其配置参数。Args: node。"""
    if not registry.has(node.operator):
        return ParsedNodeConfig(operator=None, config=None, error=None)
    operator = registry.get(node.operator)
    try:
        config = operator.CONFIG_MODEL.model_validate(node.config)
    except ValidationError as error:
        return ParsedNodeConfig(operator=operator, config=None, error=error)
    return ParsedNodeConfig(operator=operator, config=config, error=None)


def column_flow(
    graph: PipelineGraph,
    nodes: Mapping[str, GraphNode],
    *,
    analysis: GraphAnalysis | None = None,
) -> dict[str, NodeColumns]:
    """沿数据流推算各节点各端口的列键集合。Args: graph, nodes, analysis。"""
    resolved = (
        analysis if analysis is not None else GraphAnalysis(graph, nodes=nodes)
    )
    incoming = _incoming_ports(graph)
    flow: dict[str, NodeColumns] = {}
    for node_id in resolved.walk_order:
        inputs = {
            port: _produced(flow, source, source_port)
            for port, (source, source_port) in incoming.get(node_id, {}).items()
        }
        flow[node_id] = NodeColumns(
            inputs=inputs,
            outputs=dict(
                _declared(resolved.parsed_config_for(node_id), inputs)
            ),
        )
    return flow


def known_keys_by_node(
    graph: PipelineGraph,
    nodes: Mapping[str, GraphNode],
    *,
    analysis: GraphAnalysis | None = None,
) -> dict[str, frozenset[str] | None]:
    """计算各节点输入可见的列名集合。Args: graph, nodes, analysis。"""
    resolved = (
        analysis if analysis is not None else GraphAnalysis(graph, nodes=nodes)
    )
    return {
        node_id: _flattened(columns.inputs)
        for node_id, columns in resolved.flow.items()
    }


def known_columns_by_node(
    graph: PipelineGraph,
    nodes: Mapping[str, GraphNode],
    *,
    analysis: GraphAnalysis | None = None,
) -> dict[str, list[str] | None]:
    """计算各节点输入可见的有序列名列表。Args: graph, nodes, analysis。"""
    resolved = (
        analysis if analysis is not None else GraphAnalysis(graph, nodes=nodes)
    )
    return {
        node_id: _ordered(columns.inputs)
        for node_id, columns in resolved.flow.items()
    }


def _ordered(inputs: dict[str, ColumnKeys]) -> list[str] | None:
    """按输入顺序合并去重后的列名列表。Args: inputs。"""
    if not inputs:
        return None
    keys: list[str] = []
    for produced in inputs.values():
        if produced is None:
            return None
        keys += [key for key in produced if key not in keys]
    return keys


def _declared(
    parsed: ParsedNodeConfig, inputs: dict[str, ColumnKeys]
) -> ColumnsByPort:
    """推算节点在给定输入列下的各输出端口列集合。Args: parsed, inputs。"""
    if parsed.operator is None:
        return {}
    if parsed.config is None:
        return {port.name: None for port in parsed.operator.OUTPUTS}
    return parsed.operator.describe_columns(parsed.config, inputs)


def _produced(
    flow: dict[str, NodeColumns], node_id: str, port: str
) -> ColumnKeys:
    """读取指定上游节点输出端口的列键集合。Args: flow, node_id, port。"""
    known = flow.get(node_id)
    return None if known is None else known.outputs.get(port)


def _flattened(inputs: dict[str, ColumnKeys]) -> frozenset[str] | None:
    """合并各输入端口列键为不可变集合。Args: inputs。"""
    if not inputs:
        return None
    keys: set[str] = set()
    for produced in inputs.values():
        if produced is None:
            return None
        keys |= set(produced)
    return frozenset(keys)


def _following(graph: PipelineGraph) -> dict[str, tuple[str, ...]]:
    """构建每个节点到其直接下游节点元组的映射。Args: graph。"""
    edges: dict[str, list[str]] = {}
    for edge in graph.edges:
        edges.setdefault(edge.from_node, []).append(edge.to_node)
    return {key: tuple(value) for key, value in edges.items()}


def _incoming_ports(
    graph: PipelineGraph,
) -> dict[str, dict[str, tuple[str, str]]]:
    """构建各节点输入端口到上游出口端口的映射。Args: graph。"""
    edges: dict[str, dict[str, tuple[str, str]]] = {}
    for edge in graph.edges:
        edges.setdefault(edge.to_node, {})[edge.to_port] = (
            edge.from_node,
            edge.from_port,
        )
    return edges


def prediction_path(graph: PipelineGraph, model_id: str) -> set[str]:
    """收集目标模型的推理路径节点集合。Args: graph, model_id。"""
    nodes = graph.node_by_id()
    operator = registry.get(nodes[model_id].operator)
    uses_train_input = operator.MODEL_TASK in TRAINED_MODEL_TASKS and any(
        port.name == "train" for port in operator.INPUTS
    )
    upstream: dict[str, list[str]] = defaultdict(list)
    postprocess: dict[str, list[str]] = defaultdict(list)
    for edge in graph.edges:
        if (
            uses_train_input
            and edge.to_node == model_id
            and edge.to_port != "train"
        ):
            continue
        upstream[edge.to_node].append(edge.from_node)
        if edge.from_port == "scored" and edge.to_port == "scored":
            target = registry.get(nodes[edge.to_node].operator)
            if issubclass(target, PredictionPostprocess):
                postprocess[edge.from_node].append(edge.to_node)
    return _reachable(upstream, model_id) | _reachable(postprocess, model_id)


def downstream_of(graph: PipelineGraph, start: str) -> set[str]:
    """收集从起点沿下游方向可达的全部节点。Args: graph, start。"""
    return _reachable(_following(graph), start)


def _reachable(edges: Mapping[str, Sequence[str]], start: str) -> set[str]:
    """收集从起点沿指定邻接表可达的全部节点。Args: edges, start。"""
    seen: set[str] = set()
    pending = [start]
    while pending:
        node = pending.pop()
        if node not in seen:
            seen.add(node)
            pending.extend(edges.get(node, ()))
    return seen


def topological_order(
    graph: PipelineGraph, *, precedes: Mapping[str, str] | None = None
) -> list[str]:
    """返回图的拓扑排序节点列表。Args: graph, precedes。"""
    indegree = {node.id: 0 for node in graph.nodes}
    outgoing: dict[str, list[str]] = {node.id: [] for node in graph.nodes}
    for edge in graph.edges:
        if edge.from_node in outgoing and edge.to_node in indegree:
            outgoing[edge.from_node].append(edge.to_node)
            indegree[edge.to_node] += 1
    for node_id, source in (precedes or {}).items():
        outgoing[source].append(node_id)
        indegree[node_id] += 1
    queue = deque(sorted(key for key, value in indegree.items() if value == 0))
    order: list[str] = []
    while queue:
        current = queue.popleft()
        order.append(current)
        for following in outgoing[current]:
            indegree[following] -= 1
            if indegree[following] == 0:
                queue.append(following)
    return order


def source_table_codes(graph: PipelineGraph) -> tuple[str, ...]:
    """提取图中引用的全部台账编码并排序去重。Args: graph。"""
    codes: set[str] = set()
    for node in graph.nodes:
        if not registry.has(node.operator):
            continue
        for field in _table_fields(node.operator):
            value: object = node.config.get(field)
            if isinstance(value, str) and value:
                codes.add(value)
    return tuple(sorted(codes))


def _table_fields(operator_code: str) -> list[str]:
    """获取算子参数中标记为台账引用的字段名。Args: operator_code。"""
    return fields_with_widget(
        cached_model_json_schema(registry.get(operator_code).CONFIG_MODEL),
        _TABLE_WIDGET,
    )


def fields_with_widget(schema: dict[str, Any], widget: str) -> list[str]:
    """提取参数 schema 中包含指定控件标记的字段名。Args: schema, widget。"""
    raw: object = schema.get("properties", {})
    if not isinstance(raw, dict):
        return []
    properties = cast("dict[str, object]", raw)
    return [
        name
        for name, spec in properties.items()
        if isinstance(spec, dict)
        and cast("dict[str, object]", spec).get(_WIDGET_KEY) == widget
    ]
