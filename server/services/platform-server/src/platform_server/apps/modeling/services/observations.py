"""校验观察关系与运行图血统；观察引用不参与计算拓扑。"""

from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass

from platform_server.apps.modeling.canvas_protocol import require_canvas
from platform_server.apps.modeling.errors import GraphInvalid
from platform_server.apps.modeling.operators import (
    PredictionPostprocess,
    registry,
)
from platform_server.apps.modeling.operators.observation_kinds import (
    REGRESSION_EVALUATORS,
    observation_ports,
)
from platform_server.apps.modeling.protocols import ObservationKind
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphNode,
    GraphObservation,
    PipelineGraph,
)
from platform_server.apps.modeling.schemas.pipeline import (
    ObservationIssueOut,
    ObservationOutputOut,
)
from platform_server.apps.modeling.services.observation_outputs import (
    OutputMap,
    observation_outputs,
)

type PortKinds = dict[str, list[ObservationKind]]
type Incoming = Mapping[tuple[str, str], GraphEdge | None]


def _incoming(graph: PipelineGraph) -> dict[tuple[str, str], GraphEdge | None]:
    """建立目标端口到唯一入边的映射，冲突端口记为空。Args: graph。"""
    feeds: dict[tuple[str, str], GraphEdge | None] = {}
    for edge in graph.edges:
        key = (edge.to_node, edge.to_port)
        feeds[key] = None if key in feeds else edge
    return feeds


def _is_postprocess(code: str) -> bool:
    """判断算子编码是否对应预测后处理算子。Args: code。"""
    return registry.has(code) and issubclass(
        registry.get(code), PredictionPostprocess
    )


def _model_task_of(code: str) -> str | None:
    """读取已注册算子声明的模型任务类型。Args: code。"""
    return registry.get(code).MODEL_TASK if registry.has(code) else None


def _scoring_origin(
    node_id: str, nodes: Mapping[str, GraphNode], feeds: Incoming
) -> str:
    """回溯评分端口上游的非后处理算子标识。Args: node_id, nodes, feeds。"""
    seen: set[str] = set()
    while node_id not in seen:
        seen.add(node_id)
        edge = feeds.get((node_id, "scored"))
        if edge is None or edge.from_port != "scored":
            break
        source = nodes.get(edge.from_node)
        if source is None:
            break
        if not _is_postprocess(source.operator):
            return source.operator
        node_id = source.id
    return ""


def _lacks_time_data(output: ObservationOutputOut) -> bool:
    """判断输出形状是否不具备绘制时序图的数据条件。Args: output。"""
    return output.has_time_index is False or (
        output.columns is not None
        and all(column.dtype in ("bool", "string") for column in output.columns)
    )


def graph_observation_kinds(
    graph: PipelineGraph, outputs: OutputMap | None = None
) -> dict[str, PortKinds]:
    """按具名输出及数据血统推导候选图型。Args: graph, outputs。"""
    shapes = observation_outputs(graph) if outputs is None else outputs
    nodes = graph.node_by_id()
    feeds = _incoming(graph)
    result: dict[str, PortKinds] = {}
    for node in graph.nodes:
        if not registry.has(node.operator):
            continue
        operator = registry.get(node.operator)
        kinds = observation_ports(
            node.operator,
            operator.CATEGORY,
            model_task=operator.MODEL_TASK,
            has_split_plan=operator.PROVIDES_SPLIT_PLAN,
        )
        if (
            issubclass(operator, PredictionPostprocess)
            or node.operator in REGRESSION_EVALUATORS
        ) and _model_task_of(
            _scoring_origin(node.id, nodes, feeds)
        ) != "regression":
            kinds = {}
        if node.operator == "classification_metrics":
            edge = feeds.get((node.id, "scored"))
            source = None if edge is None else nodes.get(edge.from_node)
            if not (
                source
                and _model_task_of(source.operator) == "classification"
                and edge
                and edge.from_port == "scored"
            ):
                kinds = {}
        for port, shape in shapes.get(node.id, {}).items():
            if port in kinds and _lacks_time_data(shape):
                kinds[port] = [
                    kind for kind in kinds[port] if kind != "time_series"
                ]
        result[node.id] = kinds
    return result


@dataclass(frozen=True)
class _Attachments:
    """封装观察挂载校验所需的占位标识、候选图型与输出形状。"""

    occupied: set[str]
    kinds: dict[str, PortKinds]
    outputs: OutputMap


def _invalid(item: GraphObservation, context: _Attachments) -> str:
    """校验单个观察节点并返回首个错误消息。Args: item, context。"""
    if item.id in context.occupied:
        return "观察节点的标识与其他节点或连线重复"
    if item.kind not in context.kinds.get(item.source_node, {}).get(
        item.source_port, []
    ):
        return "这个来源节点、输出端口或评估任务不支持所选图型"
    if item.kind != "time_series":
        return "这种图型无需选择数据列" if item.columns else ""
    output = context.outputs.get(item.source_node, {}).get(item.source_port)
    return _time_columns(item, output)


def _time_columns(
    item: GraphObservation, output: ObservationOutputOut | None
) -> str:
    """校验时序图型观察所选列的有效性与单位一致性。Args: item, output。"""
    if not item.columns or len(set(item.columns)) != len(item.columns):
        return "时序走势需要选择一至两个不同的数值列"
    if output is None or output.columns is None:
        return ""
    columns = {column.key: column for column in output.columns}
    if not all(key in columns for key in item.columns):
        return "时序列在所选输出中不存在，请重新选择"
    selected = [columns[key] for key in item.columns]
    if any(col.dtype not in (None, "number") for col in selected):
        return "时序走势只支持数值列"
    if len({col.unit for col in selected if col.unit}) > 1:
        return "同图的两条时序须使用相同单位"
    return ""


def observation_issues(
    graph: PipelineGraph,
    kinds: dict[str, PortKinds] | None = None,
    outputs: OutputMap | None = None,
) -> list[ObservationIssueOut]:
    """列出有确定证据的挂载错误。Args: graph, kinds, outputs。"""
    items = graph.observations or []
    if not items:
        return []
    shapes = observation_outputs(graph) if outputs is None else outputs
    counts = Counter(item.id for item in items)
    occupied = {node.id for node in graph.nodes} | {
        edge.id for edge in graph.edges
    }
    context = _Attachments(
        occupied | {key for key, count in counts.items() if count > 1},
        graph_observation_kinds(graph, shapes) if kinds is None else kinds,
        shapes,
    )
    return [
        ObservationIssueOut(observation_id=item.id, message=message)
        for item in items
        if (message := _invalid(item, context))
    ]


def require_observations(graph: PipelineGraph) -> None:
    """保存前拒绝失效的观察定义。Args: graph。"""
    require_canvas(graph.format_version)
    issues = observation_issues(graph)
    if issues:
        raise GraphInvalid(issues[0].message)
