"""从算子契约和已知列推导可视化的输出形状，保留未知值。"""

from collections.abc import Mapping
from typing import Literal

from platform_server.apps.modeling.operators import CONTRACT_FRAME, registry
from platform_server.apps.modeling.schemas.graph import GraphNode, PipelineGraph
from platform_server.apps.modeling.schemas.pipeline import (
    ObservationColumnOut,
    ObservationOutputOut,
)
from platform_server.apps.modeling.services.graph_walk import GraphAnalysis

type OutputMap = dict[str, dict[str, ObservationOutputOut]]
type Dtype = Literal["number", "bool", "string"] | None
_TIME_SOURCES = {  # 产出带时间索引帧的算子
    "ledger_source",
    "bdm_source",
    "hvac_shutdown_source",
    "hvac_startup_source",
    "hvac_startup_events",
    "resample",
}
# 移除时间索引的算子
_NO_INDEX = {"group_aggregate", "describe_stats", "correlation"}
_COPY_TYPES = {  # 透传上游列数据类型的算子
    "split_samples",
    "split_dataset",
    "cast_type",
    "fill_missing",
    "drop_missing",
    "clip_outlier",
    "filter_rows",
    "hvac_startup_filter",
    "deduplicate",
    "sample_rows",
    "sort_rows",
    "select_columns",
    "select_feature",
    "time_shift",
    "lag_feature",
    "rolling_feature",
}


def _index(node: GraphNode, upstream: ObservationOutputOut) -> bool | None:
    """推导节点输出是否具有时间索引。Args: node, upstream。"""
    if node.operator in _NO_INDEX:
        return False
    if node.operator in _TIME_SOURCES:
        return True
    return upstream.has_time_index


def _dtype(node: GraphNode, key: str, inherited: Dtype) -> Dtype:
    """推导节点输出列的数据类型。Args: node, key, inherited。"""
    if node.operator == "bdm_source":
        return (
            "string" if node.config.get("value_type") == "string" else "number"
        )
    if node.operator == "cast_type" and key in (
        node.config.get("columns") or []
    ):
        target = node.config.get("to", "number")
        if target in ("number", "bool", "string"):
            return target
    if node.operator in _COPY_TYPES:
        return inherited
    return None


def _columns(
    node: GraphNode, keys: tuple[str, ...] | None, source: ObservationOutputOut
) -> list[ObservationColumnOut] | None:
    """构建节点输出的列定义列表。Args: node, keys, source。"""
    if keys is None:
        return None
    inherited = {item.key: item for item in source.columns or ()}
    result: list[ObservationColumnOut] = []
    for key in keys:
        earlier = inherited.get(key)
        dtype = _dtype(node, key, earlier.dtype if earlier else None)
        result.append(ObservationColumnOut(key=key, dtype=dtype))
    return result


def _preceding(
    node: GraphNode,
    feeds: Mapping[tuple[str, str], tuple[str, str]],
    outputs: OutputMap,
) -> ObservationOutputOut:
    """读取节点主输入端口对应的上游输出形状。

    Args: node, feeds, outputs。
    """
    port = (
        "test"
        if node.operator
        in {
            "classification_model",
            "regression_model",
            "linear_regression",
            "tree_regressor",
            "logistic_regression",
            "anomaly_model",
            "anomaly_distance",
        }
        else "frame"
    )
    source = feeds.get((node.id, port))
    if source is None:
        return ObservationOutputOut()
    return outputs.get(source[0], {}).get(source[1], ObservationOutputOut())


def observation_outputs(
    graph: PipelineGraph,
    *,
    analysis: GraphAnalysis | None = None,
) -> OutputMap:
    """计算各具名帧的可用索引及列，数据源状态未知时留空。

    Args: graph, analysis。
    """
    resolved = analysis if analysis is not None else GraphAnalysis(graph)
    nodes = resolved.nodes
    flow = resolved.flow
    feeds = {
        (e.to_node, e.to_port): (e.from_node, e.from_port) for e in graph.edges
    }
    outputs: OutputMap = {}
    for node_id in resolved.topo_order:
        node = nodes[node_id]
        if not registry.has(node.operator):
            continue
        upstream = _preceding(node, feeds, outputs)
        outputs[node.id] = {
            port.name: ObservationOutputOut(
                columns=_columns(
                    node, flow[node.id].outputs.get(port.name), upstream
                ),
                has_time_index=_index(node, upstream),
            )
            for port in registry.get(node.operator).OUTPUTS
            if port.contract == CONTRACT_FRAME
        }
    return outputs
