"""图校验：保存、导入与运行前跑的**同一份**实现。

⚠ 校验必须在**保存期**跑：参考实现写了完整的连线约束却全仓零调用，于是非法
连线要等运行到那一步才炸，长流水线里一个笔误代价极高
（docs/MODELING_DESIGN.md §12 第 7 条）。
"""

from dataclasses import dataclass
from typing import Any, cast

from pydantic import ValidationError
from pydantic_core import ErrorDetails

from platform_server.apps.modeling.operators import (
    OperatorBase,
    PredictionPostprocess,
    registry,
)
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphNode,
    PipelineGraph,
)
from platform_server.apps.modeling.services.graph_walk import (
    downstream_splits,
    fields_with_widget,
    known_keys_by_node,
    prediction_path,
    topological_order,
)

# 参数 schema 上「这是一个列引用」的标记，与算子侧的 `column_field` 同一个键
COLUMN_WIDGET = "column"
# 少于两个节点时谈不上「谁没连进来」
_MIN_CONNECTED_NODES = 2
# 后处理能接的模型任务：分类的预测值是类别、异常与规则的打分帧没有预测列
_POSTPROCESS_TASKS = ("regression",)
# 不参与推理但会改写列集合的算子；接在可服务步骤之后会造成训练/推理契约错位
_NON_SERVING_COLUMN_CHANGERS = frozenset(
    {
        "select_columns",
        "group_aggregate",
        "key_join",
        "ledger_join",
        "concat_rows",
    }
)
# 推理期可将非空输入转为 null 的算子，其后接缺失值填充并非死代码
_COERCE_NULL_OP = "cast_type"
_INVALID_NULL_OPS = frozenset({"column_math", "numeric_transform"})
# 报「上游没有这一列」时最多把现有列名列出这么多个。⚠ 必须封顶：一张宽表能把
# 一句提示撑成整屏，而用户要的只是「原来上游是这几列」
_LISTED_KEYS = 8

# pydantic 的报错类型 → 一句中文。它是给最终用户看的，不能出现英文与类型名
_VALUE_ERROR_PREFIX = "Value error, "
_COMPLAINTS: dict[str, str] = {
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
    """一条校验问题。`node_id` / `edge_id` 给界面定位，二者都空表示整图问题。"""

    message: str
    node_id: str = ""
    edge_id: str = ""


def check_graph(graph: PipelineGraph) -> list[GraphIssue]:
    """把一张图的全部问题一次列出来，不在第一条就返回。

    ⚠ 逐条列出而不是遇错即停：用户改完一条再跑一次才发现第二条，是最劝退的
    交互。
    Args: graph。
    """
    issues = _check_nodes(graph)
    nodes = graph.node_by_id()
    issues += _check_edges(graph, nodes)
    if issues:
        return issues
    return (
        _check_ports_wired(graph)
        + _check_acyclic(graph)
        + _check_isolated(graph)
        + _check_columns(graph, nodes)
        + _check_fit_before_split(graph, nodes)
        + _check_postprocess(graph, nodes)
        + _check_serving_chain(graph, nodes)
    )


def check_graph_structure(graph: PipelineGraph) -> list[GraphIssue]:
    """检查与配置完整性无关的图结构；Args: graph。"""
    issues = _check_nodes(graph, should_check_config=False)
    if issues:
        return issues
    nodes = graph.node_by_id()
    issues += _check_edges(graph, nodes)
    if issues:
        return issues
    return (
        _check_ports_wired(graph)
        + _check_acyclic(graph)
        + _check_isolated(graph)
        + _check_fit_before_split(graph, nodes)
        + _check_postprocess(graph, nodes)
        + _check_serving_chain(graph, nodes)
    )


def _check_nodes(
    graph: PipelineGraph, *, should_check_config: bool = True
) -> list[GraphIssue]:
    """节点 id 唯一、算子认识、参数能解析。

    Args: graph。
    """
    issues: list[GraphIssue] = []
    seen: set[str] = set()
    for node in graph.nodes:
        if node.id in seen:
            issues.append(GraphIssue("节点 id 重复", node_id=node.id))
        seen.add(node.id)
        if not registry.has(node.operator):
            issues.append(
                GraphIssue(f"不认识的算子「{node.operator}」", node_id=node.id)
            )
            continue
        if should_check_config:
            issues += _check_config(node)
    if not graph.nodes:
        issues.append(GraphIssue("流水线是空的，先拖一个取数算子进来"))
    return issues


def _check_config(node: GraphNode) -> list[GraphIssue]:
    """一个节点的参数能不能被它的算子接受。

    Args: node。
    """
    operator = registry.get(node.operator)
    try:
        operator.CONFIG_MODEL.model_validate(node.config)
    except ValidationError as error:
        titles = _titles_of(operator)
        return [
            GraphIssue(
                f"参数「{_field_of(item, titles)}」{_complaint_of(item)}",
                node_id=node.id,
            )
            for item in error.errors()
        ]
    return []


def _check_edges(
    graph: PipelineGraph, nodes: dict[str, GraphNode]
) -> list[GraphIssue]:
    """边的两端节点存在、端口存在、契约相等、输入端口不重复接线。

    Args: graph, nodes。
    """
    issues: list[GraphIssue] = []
    taken: set[tuple[str, str]] = set()
    for edge in graph.edges:
        if edge.from_node not in nodes or edge.to_node not in nodes:
            issues.append(GraphIssue("这条连线的一端已不存在", edge_id=edge.id))
            continue
        # 端点算子不认识的，节点那条问题已经说清楚了，这里查端口会直接抛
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
    edge: GraphEdge, nodes: dict[str, GraphNode]
) -> list[GraphIssue]:
    """一条边两端的端口与契约。

    Args: edge, nodes。
    """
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
    """必填的输入端口都接上了。

    Args: graph。
    """
    wired = {(edge.to_node, edge.to_port) for edge in graph.edges}
    return [
        GraphIssue(
            f"入口「{port.label or port.name}」还没接线", node_id=node.id
        )
        for node in graph.nodes
        for port in registry.get(node.operator).INPUTS
        if port.is_required and (node.id, port.name) not in wired
    ]


def _check_acyclic(graph: PipelineGraph) -> list[GraphIssue]:
    """图里不许有环。

    Args: graph。
    """
    if len(topological_order(graph)) == len(graph.nodes):
        return []
    return [GraphIssue("流水线里有环，数据会绕回自己")]


def _check_isolated(graph: PipelineGraph) -> list[GraphIssue]:
    """多于一个节点时，不许有谁一根线都没有。

    Args: graph。
    """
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
    graph: PipelineGraph, nodes: dict[str, GraphNode]
) -> list[GraphIssue]:
    """列引用参数指向的列，必须在上游真的有。

    ⚠ 上游取数没有显式列清单时列集合是未知的，这一项跳过——宁可漏报也不误报。
    Args: graph, nodes。
    """
    issues: list[GraphIssue] = []
    known = known_keys_by_node(graph, nodes)
    for node in graph.nodes:
        keys = known.get(node.id)
        if keys is None:
            continue
        operator = registry.get(node.operator)
        config = operator.CONFIG_MODEL.model_validate(node.config).model_dump()
        for field in _column_fields(operator, config):
            issues += _check_one_column(node, field, keys)
    return issues


def _check_one_column(
    node: GraphNode, field: "_ColumnField", keys: frozenset[str]
) -> list[GraphIssue]:
    """一个列引用参数里的每个列名。

    ⚠ 报错要同时说出**是哪个参数**与**上游现有哪些列**：只说「上游没有列 F1」
    的话，用户看不出这条抱怨来自下游某个节点，只会以为是取数那一步必须把列
    选全——真相是取数把列选窄了，而下游还留着窄之前勾的那几列。
    Args: node, field, keys。
    """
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
    """把上游现有的列名折成一句可读的枚举。

    Args: keys。
    """
    if not keys:
        return "上游一列都没有"
    ordered = sorted(keys)
    shown = "、".join(ordered[:_LISTED_KEYS])
    if len(ordered) <= _LISTED_KEYS:
        return f"上游现有：{shown}"
    return f"上游现有：{shown} 等 {len(ordered)} 列"


def _check_fit_before_split(
    graph: PipelineGraph, nodes: dict[str, GraphNode]
) -> list[GraphIssue]:
    """带拟合的算子与它下游的切分之间，不许改变行数、也不许有两个切分。

    ⚠ 这两条是防泄漏的前提：带拟合的算子按「同一份切法」只在训练行上算统计量，
    中间行数一变，算出来的训练行就与切分算子的不是同一批（设计文档 §5.3）。
    Args: graph, nodes。
    """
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
    return issubclass(registry.get(node.operator), PredictionPostprocess)


def _check_postprocess(
    graph: PipelineGraph, nodes: dict[str, GraphNode]
) -> list[GraphIssue]:
    """后处理只能串在回归模型的打分口之后，且不许分叉。

    ⚠ 推理链是按拓扑序排成的一条直线：两条并排的后处理在界面上是两路，线上却会
    先后都过一遍，算出的数与任何一路的评估都对不上。
    Args: graph, nodes。
    """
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
    graph: PipelineGraph, nodes: dict[str, GraphNode], edge: GraphEdge
) -> bool:
    """沿后处理链往上走，看源头是不是回归模型的打分口。

    ⚠ 带 `seen`：环要到 `_check_acyclic` 才报，这里不能先转死。
    Args: graph, nodes, edge。
    """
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
    graph: PipelineGraph, nodes: dict[str, GraphNode]
) -> list[GraphIssue]:
    """检查可服务模型上游的推理链顺序，拦截契约错位与不可达填充。

    ⚠ 按平台 ADR-0010，仅链首连续 `FILLS_MISSING` 步骤对入口缺值生效；
    不参与推理的列变更步骤接在可服务步骤之后同样会导致训练与推理列集漂移。
    Args: graph, nodes。
    """
    models = [
        node.id
        for node in graph.nodes
        if registry.get(node.operator).SERVING_CHANNEL
    ]
    if not models:
        return []
    order = topological_order(graph)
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
    nodes: dict[str, GraphNode],
    order: list[str],
    parents_by_node: dict[str, list[str]],
    model_id: str,
) -> list[GraphIssue]:
    """核查单个可服务模型上游路径中的非可服务改列与不可达填充。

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
    nodes: dict[str, GraphNode],
) -> list[str]:
    """汇总某节点上游全部可服务祖先，按拓扑序去重。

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
    nodes: dict[str, GraphNode],
) -> GraphIssue | None:
    """判定单个上游节点是否破坏可服务链契约或成为不可达填充。

    Args: node, ancestors, nodes。
    """
    if not ancestors:
        return None
    operator = registry.get(node.operator)
    if (
        not operator.ENABLED_IN_SERVING
        and not operator.PROVIDES_SPLIT_PLAN
        and _changes_columns_without_serving(node)
    ):
        return GraphIssue(
            _column_change_message(node, operator, nodes[ancestors[-1]]),
            node_id=node.id,
        )
    if operator.FILLS_MISSING:
        blockers = [
            ancestor_id
            for ancestor_id in ancestors
            if not registry.get(nodes[ancestor_id].operator).FILLS_MISSING
        ]
        if blockers and not any(
            _can_produce_null_in_serving(nodes[ancestor_id])
            for ancestor_id in blockers
        ):
            blocker_name = registry.get(nodes[blockers[0]].operator).NAME
            return GraphIssue(
                f"「{operator.NAME}」位于「{blocker_name}」之后，"
                "推理期仅链首连续的缺失值填充对入口缺值生效；"
                f"请将其移至「{blocker_name}」之前",
                node_id=node.id,
            )
    return None


def _parents_by_node(graph: PipelineGraph) -> dict[str, list[str]]:
    parents: dict[str, list[str]] = {}
    for edge in graph.edges:
        parents.setdefault(edge.to_node, []).append(edge.from_node)
    return parents


def _changes_columns_without_serving(node: GraphNode) -> bool:
    if node.operator in _NON_SERVING_COLUMN_CHANGERS:
        return True
    return node.operator == "drop_missing" and node.config.get("axis") == "col"


def _can_produce_null_in_serving(node: GraphNode) -> bool:
    if node.operator == _COERCE_NULL_OP:
        return node.config.get("on_error", "coerce") == "coerce"
    if node.operator in _INVALID_NULL_OPS:
        return node.config.get("on_invalid") == "null"
    return False


def _column_change_message(
    node: GraphNode, operator: type[OperatorBase], upstream: GraphNode
) -> str:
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
    """一个列引用参数：图里存的键名，以及给人看的标题。"""

    name: str
    title: str


def _column_fields(
    operator: type[OperatorBase], config: dict[str, object]
) -> list[_ColumnField]:
    """算子参数里哪些字段是列引用。

    Args: operator, config。
    """
    schema = operator.CONFIG_MODEL.model_json_schema()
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
    """只检查当前计算会使用的列引用；Args: spec, config。"""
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


def _titles_of(operator: type[OperatorBase]) -> dict[str, str]:
    """算子参数的「键名 → 标题」表。

    Args: operator。
    """
    return _titles_in(operator.CONFIG_MODEL.model_json_schema())


def _titles_in(schema: dict[str, Any]) -> dict[str, str]:
    """一份参数 schema 里每个字段的标题。没写标题的退回键名。

    Args: schema。
    """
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
    """把 pydantic 的英文报错换成一句中文。

    ⚠ 认不出来的类型原样透出英文而不是吞掉：一句看不懂的英文也比「参数不合法」
    有用，至少能搜。
    Args: item。
    """
    kind = str(item["type"])
    said = _COMPLAINTS.get(kind)
    return (
        said
        if said is not None
        else str(item["msg"]).removeprefix(_VALUE_ERROR_PREFIX)
    )


def _field_of(item: ErrorDetails, titles: dict[str, str]) -> str:
    """报错落在哪个参数上，用标题而不是键名。取不出来时给中性的占位。

    ⚠ 键名是英文标识（`table_code` / `target_column`），直接印给最终用户看的话
    他在界面上找不到对应的那一栏——界面上写的是「数据台账」「目标列」。
    Args: item, titles。
    """
    location = item["loc"]
    if not location:
        return "参数"
    name = str(location[0])
    return titles.get(name, name)
