"""提供流水线图的保存、导入与运行前校验能力。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, cast

from pydantic_core import ErrorDetails

from platform_server.apps.modeling.operators import (
    OperatorBase,
    PredictionPostprocess,
    cached_model_json_schema,
    registry,
)
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphNode,
    PipelineGraph,
)
from platform_server.apps.modeling.services.graph_walk import (
    GraphAnalysis,
    ParsedNodeConfig,
    downstream_splits,
    fields_with_widget,
    known_keys_by_node,
    prediction_path,
)

COLUMN_WIDGET = "column"  # 参数 schema 中列引用控件标记
_MIN_CONNECTED_NODES = 2  # 孤立节点校验的最小节点数阈值
_POSTPROCESS_TASKS = ("regression",)  # 支持挂接后处理的模型任务
_LISTED_KEYS = 8  # 缺失列提示中最多列出的上游列名数

_VALUE_ERROR_PREFIX = "Value error, "  # 校验异常文本中需剥离的前缀
_COMPLAINTS: dict[str, str] = {  # 校验错误类型到中文提示的映射
    "missing": "是必填的",
    "extra_forbidden": "这个算子不认识",
    "literal_error": "取值不在可选范围内",
    "enum": "取值不在可选范围内",
    "bool_parsing": "要填是 / 否",
    "int_parsing": "要填一个整数",
    "int_type": "要填一个整数",
    "float_parsing": "要填一个数",
    "float_type": "要填一个数",
    "finite_number": "要填有限数值",
    "string_type": "要填一段文字",
    "list_type": "要填一组值",
    "greater_than": "太小了",
    "greater_than_equal": "太小了",
    "less_than": "太大了",
    "less_than_equal": "太大了",
    "too_long": "填得太多了",
    "too_short": "至少要选一项",
    "string_pattern_mismatch": "格式不对",
    "string_too_short": "不能留空",
}


@dataclass(frozen=True)
class GraphIssue:
    """图校验发现的单个问题及其定位标识。"""

    message: str
    node_id: str = ""
    edge_id: str = ""


def check_graph(
    graph: PipelineGraph,
    *,
    analysis: GraphAnalysis | None = None,
) -> list[GraphIssue]:
    """执行整图完整性与契约校验并返回全部问题。Args: graph, analysis。"""
    resolved = analysis if analysis is not None else GraphAnalysis(graph)
    issues = _check_nodes(graph, resolved)
    nodes = resolved.nodes
    issues += _check_edges(graph, nodes)
    if issues:
        return issues
    return (
        _check_ports_wired(graph)
        + _check_acyclic(graph, resolved)
        + _check_isolated(graph)
        + _check_columns(graph, nodes, resolved)
        + _check_fit_before_split(graph, nodes)
        + _check_postprocess(graph, nodes)
        + _check_serving_chain(graph, nodes, resolved)
    )


def check_graph_structure(
    graph: PipelineGraph,
    *,
    analysis: GraphAnalysis | None = None,
) -> list[GraphIssue]:
    """执行不依赖配置完整性的图结构校验。Args: graph, analysis。"""
    resolved = analysis if analysis is not None else GraphAnalysis(graph)
    issues = _check_nodes(graph, resolved, should_check_config=False)
    if issues:
        return issues
    nodes = resolved.nodes
    issues += _check_edges(graph, nodes)
    if issues:
        return issues
    return (
        _check_ports_wired(graph)
        + _check_acyclic(graph, resolved)
        + _check_isolated(graph)
        + _check_fit_before_split(graph, nodes)
        + _check_postprocess(graph, nodes)
        + _check_serving_chain(graph, nodes, resolved)
    )


def check_graph_config(
    graph: PipelineGraph,
    *,
    analysis: GraphAnalysis | None = None,
) -> list[GraphIssue]:
    """校验已通过结构校验的流水线图的节点配置与列引用。

    Args: graph, analysis。
    """
    if not graph.nodes:
        return []
    resolved = analysis if analysis is not None else GraphAnalysis(graph)
    issues: list[GraphIssue] = []
    for index, node in enumerate(graph.nodes):
        issues += _check_config(node, resolved.parsed_config(index))
    if issues:
        return issues
    return _check_columns(graph, resolved.nodes, resolved)


def _check_nodes(
    graph: PipelineGraph,
    analysis: GraphAnalysis,
    *,
    should_check_config: bool = True,
) -> list[GraphIssue]:
    """校验节点唯一性、算子已注册及可选配置合法性。

    Args: graph, analysis, should_check_config。
    """
    issues: list[GraphIssue] = []
    seen: set[str] = set()
    for index, node in enumerate(graph.nodes):
        if node.id in seen:
            issues.append(GraphIssue("节点 id 重复", node_id=node.id))
        seen.add(node.id)
        if not registry.has(node.operator):
            issues.append(
                GraphIssue(f"不认识的算子「{node.operator}」", node_id=node.id)
            )
            continue
        if should_check_config:
            issues += _check_config(node, analysis.parsed_config(index))
    if not graph.nodes:
        issues.append(GraphIssue("流水线是空的，先拖一个取数算子进来"))
    return issues


def _check_config(
    node: GraphNode, parsed: ParsedNodeConfig
) -> list[GraphIssue]:
    """校验单个节点的配置参数是否满足算子要求。Args: node, parsed。"""
    if parsed.error is None:
        return []
    titles = _titles_of(registry.get(node.operator))
    return [
        GraphIssue(
            f"参数「{_field_of(item, titles)}」{_complaint_of(item)}",
            node_id=node.id,
        )
        for item in parsed.error.errors()
    ]


def _check_edges(
    graph: PipelineGraph, nodes: Mapping[str, GraphNode]
) -> list[GraphIssue]:
    """校验连线端点存在性、端口契约及输入口唯一性。Args: graph, nodes。"""
    issues: list[GraphIssue] = []
    taken: set[tuple[str, str]] = set()
    for edge in graph.edges:
        if edge.from_node not in nodes or edge.to_node not in nodes:
            issues.append(GraphIssue("这条连线的一端已不存在", edge_id=edge.id))
            continue
        if not (
            registry.has(nodes[edge.from_node].operator)
            and registry.has(nodes[edge.to_node].operator)
        ):
            continue
        issues += _check_edge_ports(edge, nodes)
        if (edge.to_node, edge.to_port) in taken:
            issues.append(GraphIssue("同一个输入口接了两条线", edge_id=edge.id))
        taken.add((edge.to_node, edge.to_port))
    return issues


def _check_edge_ports(
    edge: GraphEdge, nodes: Mapping[str, GraphNode]
) -> list[GraphIssue]:
    """校验单条连线两端端口存在且契约匹配。Args: edge, nodes。"""
    source = registry.get(nodes[edge.from_node].operator)
    target = registry.get(nodes[edge.to_node].operator)
    out_port = next(
        (port for port in source.OUTPUTS if port.name == edge.from_port), None
    )
    in_port = next(
        (port for port in target.INPUTS if port.name == edge.to_port), None
    )
    if out_port is None or in_port is None:
        return [GraphIssue("这条连线接在一个不存在的端口上", edge_id=edge.id)]
    if out_port.contract != in_port.contract:
        return [
            GraphIssue(
                f"「{source.NAME}」的输出接不到「{target.NAME}」的这个入口上",
                edge_id=edge.id,
            )
        ]
    return []


def _check_ports_wired(graph: PipelineGraph) -> list[GraphIssue]:
    """校验所有必填输入端口均已接线。Args: graph。"""
    wired = {(edge.to_node, edge.to_port) for edge in graph.edges}
    return [
        GraphIssue(
            f"入口「{port.label or port.name}」还没接线", node_id=node.id
        )
        for node in graph.nodes
        for port in registry.get(node.operator).INPUTS
        if port.is_required and (node.id, port.name) not in wired
    ]


def _check_acyclic(
    graph: PipelineGraph, analysis: GraphAnalysis
) -> list[GraphIssue]:
    """校验流水线图中不存在环。Args: graph, analysis。"""
    if len(analysis.topo_order) == len(graph.nodes):
        return []
    return [GraphIssue("流水线里有环，数据会绕回自己")]


def _check_isolated(graph: PipelineGraph) -> list[GraphIssue]:
    """校验多节点图中不存在孤立节点。Args: graph。"""
    if len(graph.nodes) < _MIN_CONNECTED_NODES:
        return []
    touched = {edge.from_node for edge in graph.edges} | {
        edge.to_node for edge in graph.edges
    }
    return [
        GraphIssue("这个节点没有连进流水线", node_id=node.id)
        for node in graph.nodes
        if node.id not in touched
    ]


def _check_columns(
    graph: PipelineGraph,
    nodes: Mapping[str, GraphNode],
    analysis: GraphAnalysis,
) -> list[GraphIssue]:
    """校验列引用参数所指列均存在于上游已知列集合中。

    Args: graph, nodes, analysis。
    """
    issues: list[GraphIssue] = []
    known = known_keys_by_node(graph, nodes, analysis=analysis)
    for index, node in enumerate(graph.nodes):
        keys = known.get(node.id)
        if keys is None:
            continue
        operator = registry.get(node.operator)
        config = analysis.require_config(index).model_dump()
        for field in _column_fields(operator, config):
            issues += _check_one_column(node, field, keys)
    return issues


def _check_one_column(
    node: GraphNode, field: "_ColumnField", keys: frozenset[str]
) -> list[GraphIssue]:
    """校验单个列引用字段中的列名是否均存在于上游。Args: node, field, keys。"""
    raw: object = node.config.get(field.name)
    if isinstance(raw, dict):
        referenced = list(cast("dict[str, object]", raw))
    else:
        referenced = (
            cast("list[object]", raw) if isinstance(raw, list) else [raw]
        )
    return [
        GraphIssue(
            f"参数「{field.title}」里的列「{value}」上游没有，{_listed(keys)}",
            node_id=node.id,
        )
        for value in referenced
        if isinstance(value, str) and value and value not in keys
    ]


def _listed(keys: frozenset[str]) -> str:
    """将上游现有列名集合格式化为可读摘要。Args: keys。"""
    if not keys:
        return "上游一列都没有"
    ordered = sorted(keys)
    shown = "、".join(ordered[:_LISTED_KEYS])
    if len(ordered) <= _LISTED_KEYS:
        return f"上游现有：{shown}"
    return f"上游现有：{shown} 等 {len(ordered)} 列"


def _check_fit_before_split(
    graph: PipelineGraph, nodes: Mapping[str, GraphNode]
) -> list[GraphIssue]:
    """校验带拟合步骤与下游切分步骤间的拓扑约束。Args: graph, nodes。"""
    issues: list[GraphIssue] = []
    for node in graph.nodes:
        if not registry.get(node.operator).REQUIRES_FIT:
            continue
        splits, resized = downstream_splits(graph, nodes, node.id)
        if len(splits) > 1:
            issues.append(
                GraphIssue(
                    "这一步下游有多个切分，说不清按哪一个防泄漏",
                    node_id=node.id,
                )
            )
        if splits and resized:
            issues.append(
                GraphIssue(
                    "这一步与下游的切分之间有会改变行数的算子，防泄漏会算错",
                    node_id=node.id,
                )
            )
    return issues


def _is_postprocess(node: GraphNode) -> bool:
    """判断节点是否属于预测后处理算子。Args: node。"""
    return issubclass(registry.get(node.operator), PredictionPostprocess)


def _check_postprocess(
    graph: PipelineGraph, nodes: Mapping[str, GraphNode]
) -> list[GraphIssue]:
    """校验后处理节点仅线性串接在回归模型打分输出之后。Args: graph, nodes。"""
    issues: list[GraphIssue] = []
    feeders: set[tuple[str, str]] = set()
    for edge in graph.edges:
        if not _is_postprocess(nodes[edge.to_node]):
            continue
        if (
            nodes[edge.to_node].operator == "hvac_compliance_zero"
            and edge.to_port == "facts"
        ):
            if (
                nodes[edge.from_node].operator != "hvac_startup_events"
                or sum(
                    node.operator == "hvac_startup_events"
                    for node in nodes.values()
                )
                != 1
            ):
                issues.append(
                    GraphIssue(
                        "达标状态必须来自本图唯一的原始开机事件源",
                        node_id=edge.to_node,
                    )
                )
            continue
        feeder = (edge.from_node, edge.from_port)
        if feeder in feeders:
            issues.append(
                GraphIssue(
                    "一个打分输出只能接一条后处理链，请把后处理首尾串起来",
                    node_id=edge.to_node,
                )
            )
        feeders.add(feeder)
        if not _reaches_regression(graph, nodes, edge):
            issues.append(
                GraphIssue(
                    "后处理只能接在回归模型的「测试打分」输出之后",
                    node_id=edge.to_node,
                )
            )
    return issues


def _reaches_regression(
    graph: PipelineGraph, nodes: Mapping[str, GraphNode], edge: GraphEdge
) -> bool:
    """判断后处理链上游是否追溯到回归模型打分端口。Args: graph, nodes, edge。"""
    seen: set[str] = set()
    current: GraphEdge | None = edge
    while current is not None and current.from_node not in seen:
        source = nodes[current.from_node]
        seen.add(current.from_node)
        if not _is_postprocess(source):
            operator = registry.get(source.operator)
            return (
                operator.MODEL_TASK in _POSTPROCESS_TASKS
                and current.from_port == "scored"
            )
        current = next(
            (
                item
                for item in graph.edges
                if item.to_node == source.id and item.to_port == "scored"
            ),
            None,
        )
    return False


def _check_serving_chain(
    graph: PipelineGraph,
    nodes: Mapping[str, GraphNode],
    analysis: GraphAnalysis,
) -> list[GraphIssue]:
    """校验可服务模型上游链中不含非推理期改列步骤。

    Args: graph, nodes, analysis。
    """
    models = [
        node.id
        for node in graph.nodes
        if registry.get(node.operator).SERVING_CHANNEL
    ]
    if not models:
        return []
    order = analysis.topo_order
    parents_by_node = _parents_by_node(graph)
    issues: list[GraphIssue] = []
    reported: set[tuple[str, str]] = set()
    for model_id in models:
        for issue in _serving_issues_for_model(
            graph, nodes, order, parents_by_node, model_id
        ):
            key = (issue.node_id, issue.message)
            if key not in reported:
                reported.add(key)
                issues.append(issue)
    return issues


def _serving_issues_for_model(
    graph: PipelineGraph,
    nodes: Mapping[str, GraphNode],
    order: Sequence[str],
    parents_by_node: dict[str, list[str]],
    model_id: str,
) -> list[GraphIssue]:
    """收集单个可服务模型上游的非推理改列问题。

    Args: graph, nodes, order, parents_by_node, model_id。
    """
    upstream = {
        node_id
        for node_id in prediction_path(graph, model_id)
        if node_id != model_id and not _is_postprocess(nodes[node_id])
    }
    ancestors_by_node: dict[str, list[str]] = {}
    issues: list[GraphIssue] = []
    for node_id in order:
        if node_id not in upstream:
            continue
        ancestors = _serving_ancestors(
            node_id, upstream, parents_by_node, ancestors_by_node, nodes
        )
        ancestors_by_node[node_id] = ancestors
        issue = _serving_node_issue(nodes[node_id], ancestors, nodes)
        if issue is not None:
            issues.append(issue)
    return issues


def _serving_ancestors(
    node_id: str,
    upstream: set[str],
    parents_by_node: dict[str, list[str]],
    ancestors_by_node: dict[str, list[str]],
    nodes: Mapping[str, GraphNode],
) -> list[str]:
    """收集节点上游的可服务祖先列表。

    Args: node_id, upstream, parents_by_node, ancestors_by_node, nodes。
    """
    found: list[str] = []
    seen: set[str] = set()
    for parent in parents_by_node.get(node_id, ()):
        if parent not in upstream:
            continue
        for ancestor in ancestors_by_node.get(parent, ()):
            if ancestor not in seen:
                seen.add(ancestor)
                found.append(ancestor)
        if (
            registry.get(nodes[parent].operator).ENABLED_IN_SERVING
            and parent not in seen
        ):
            seen.add(parent)
            found.append(parent)
    return found


def _serving_node_issue(
    node: GraphNode,
    ancestors: list[str],
    nodes: Mapping[str, GraphNode],
) -> GraphIssue | None:
    """判定单个上游节点是否破坏可服务推理链契约。

    Args: node, ancestors, nodes。
    """
    if not ancestors:
        return None
    operator = registry.get(node.operator)
    if (
        not operator.ENABLED_IN_SERVING
        and not operator.PROVIDES_SPLIT_PLAN
        and _changes_columns_without_serving(node, operator)
    ):
        return GraphIssue(
            _column_change_message(node, operator, nodes[ancestors[-1]]),
            node_id=node.id,
        )
    return None


def _parents_by_node(graph: PipelineGraph) -> dict[str, list[str]]:
    """构建每个节点到其直接父节点列表的映射。Args: graph。"""
    parents: dict[str, list[str]] = {}
    for edge in graph.edges:
        parents.setdefault(edge.to_node, []).append(edge.from_node)
    return parents


def _changes_columns_without_serving(
    node: GraphNode, operator: type[OperatorBase[Any]]
) -> bool:
    """判断节点是否在非推理期改变输出列集合。Args: node, operator。"""
    if operator.CHANGES_COLUMNS_WITHOUT_SERVING:
        return True
    return node.operator == "drop_missing" and node.config.get("axis") == "col"


def _column_change_message(
    node: GraphNode, operator: type[OperatorBase[Any]], upstream: GraphNode
) -> str:
    """生成非推理期改列冲突的提示文本。Args: node, operator, upstream。"""
    upstream_name = registry.get(upstream.operator).NAME
    if node.operator == "select_columns":
        return (
            f"「{operator.NAME}」仅在训练准备阶段生效，不会在推理期执行，"
            f"不能放在「{upstream_name}」之后；"
            "请移到可服务步骤之前或改用「特征筛选」"
        )
    return (
        f"「{operator.NAME}」会改变列集合且不在推理期执行，"
        f"不能放在「{upstream_name}」之后"
    )


@dataclass(frozen=True)
class _ColumnField:
    """列引用参数的字段名与展示标题。"""

    name: str
    title: str


def _column_fields(
    operator: type[OperatorBase[Any]], config: dict[str, object]
) -> list[_ColumnField]:
    """提取算子当前生效配置下的列引用参数列表。Args: operator, config。"""
    schema = cached_model_json_schema(operator.CONFIG_MODEL)
    titles = _titles_in(schema)
    properties: object = schema.get("properties", {})
    declared = (
        cast("dict[str, object]", properties)
        if isinstance(properties, dict)
        else {}
    )
    return [
        _ColumnField(name=name, title=titles.get(name, name))
        for name in (
            *fields_with_widget(schema, COLUMN_WIDGET),
            *fields_with_widget(schema, "column-aggregations"),
        )
        if _column_is_active(declared.get(name), config)
    ]


def _column_is_active(spec: object, config: dict[str, object]) -> bool:
    """判断列引用参数在当前配置下是否生效。Args: spec, config。"""
    if not isinstance(spec, dict):
        return True
    conditions: object = cast("dict[str, object]", spec).get(
        "x-dt-visible-when", {}
    )
    if not isinstance(conditions, dict):
        return True
    for key, choices in cast("dict[str, object]", conditions).items():
        if isinstance(choices, list) and config.get(key) not in cast(
            "list[object]", choices
        ):
            return False
    return True


def _titles_of(operator: type[OperatorBase[Any]]) -> dict[str, str]:
    """提取算子参数键名到展示标题的映射。Args: operator。"""
    return _titles_in(cached_model_json_schema(operator.CONFIG_MODEL))


def _titles_in(schema: dict[str, Any]) -> dict[str, str]:
    """从参数 schema 中提取字段键名到标题的映射。Args: schema。"""
    raw: object = schema.get("properties", {})
    if not isinstance(raw, dict):
        return {}
    properties = cast("dict[str, object]", raw)
    titles: dict[str, str] = {}
    for name, spec in properties.items():
        found = (
            cast("dict[str, object]", spec).get("title")
            if isinstance(spec, dict)
            else None
        )
        titles[name] = str(found) if isinstance(found, str) else name
    return titles


def _complaint_of(item: ErrorDetails) -> str:
    """将参数校验错误转换为可读中文提示。Args: item。"""
    kind = str(item["type"])
    said = _COMPLAINTS.get(kind)
    return (
        said
        if said is not None
        else str(item["msg"]).removeprefix(_VALUE_ERROR_PREFIX)
    )


def _field_of(item: ErrorDetails, titles: dict[str, str]) -> str:
    """获取校验错误对应的参数展示标题。Args: item, titles。"""
    location = item["loc"]
    if not location:
        return "参数"
    name = str(location[0])
    return titles.get(name, name)
