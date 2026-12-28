"""提供工作流图的版本令牌计算、并发保存校验与计算标识生成能力。"""

import hashlib
import json
from typing import Any

from pydantic import ValidationError

from platform_server.apps.modeling.errors import GraphRevisionConflict
from platform_server.apps.modeling.operators.registry import (
    OperatorRegistryError,
)
from platform_server.apps.modeling.schemas.graph import (
    GRAPH_FORMAT_VERSION,
    OBSERVATION_FORMAT_VERSION,
    PipelineGraph,
)
from platform_server.apps.modeling.services.graph_walk import GraphAnalysis


def revision_of(raw: dict[str, Any]) -> str:
    """计算存储文档的规范化版本摘要。Args: raw。"""
    packed = json.dumps(
        raw, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    return hashlib.sha256(packed.encode()).hexdigest()


def require_current(
    raw: dict[str, Any], graph: PipelineGraph, expected: str | None
) -> None:
    """校验图格式兼容性与预期保存版本。Args: raw, graph, expected。"""
    current = raw.get("format_version", GRAPH_FORMAT_VERSION)
    if current not in (GRAPH_FORMAT_VERSION, OBSERVATION_FORMAT_VERSION):
        raise GraphRevisionConflict("工作流图格式暂不支持编辑")
    if (
        current != GRAPH_FORMAT_VERSION
        and graph.format_version == GRAPH_FORMAT_VERSION
    ):
        raise GraphRevisionConflict(
            "工作流已有观察节点，请使用新版画布重新打开"
        )
    if expected is None and graph.format_version == GRAPH_FORMAT_VERSION:
        return
    if expected != revision_of(raw):
        raise GraphRevisionConflict("画布已经更新，请重新加载后再保存")


def frozen_graph(
    graph: PipelineGraph,
    *,
    analysis: GraphAnalysis | None = None,
) -> PipelineGraph:
    """返回各节点配置规范化后的计算图副本。Args: graph, analysis。"""
    resolved = analysis if analysis is not None else GraphAnalysis(graph)
    nodes = [
        node.model_copy(
            update={
                "config": resolved.require_config(index).model_dump(mode="json")
            }
        )
        for index, node in enumerate(graph.nodes)
    ]
    return graph.model_copy(update={"nodes": nodes})


def computation_key(graph: PipelineGraph) -> str:
    """基于节点算子、配置与连接关系生成计算标识。Args: graph。"""
    nodes = sorted(graph.nodes, key=lambda item: item.id)
    return revision_of(
        {
            "nodes": [(node.id, node.operator, node.config) for node in nodes],
            "edges": sorted(
                (edge.from_node, edge.from_port, edge.to_node, edge.to_port)
                for edge in graph.edges
            ),
        }
    )


def draft_computation_key(graph: PipelineGraph) -> str:
    """为可解析参数的草稿图生成计算标识，否则返回空串。Args: graph。"""
    try:
        frozen = frozen_graph(graph)
    except (ValidationError, OperatorRegistryError):
        return ""
    return computation_key(frozen)
