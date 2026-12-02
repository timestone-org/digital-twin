"""观察图的整图保存版本令牌。"""

import hashlib
import json
from typing import Any

from pydantic import ValidationError

from platform_server.apps.modeling.errors import GraphRevisionConflict
from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.operators.registry import (
    OperatorRegistryError,
)
from platform_server.apps.modeling.schemas.graph import (
    GRAPH_FORMAT_VERSION,
    OBSERVATION_FORMAT_VERSION,
    PipelineGraph,
)


def revision_of(raw: dict[str, Any]) -> str:
    """对存储文档的规范 JSON 取摘要。Args: raw。"""
    packed = json.dumps(
        raw, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    return hashlib.sha256(packed.encode()).hexdigest()


def require_current(
    raw: dict[str, Any], graph: PipelineGraph, expected: str | None
) -> None:
    """锁定工作流后校验预期版本并阻止旧版覆盖。Args: raw, graph, expected。"""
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


def frozen_graph(graph: PipelineGraph) -> PipelineGraph:
    """冻结已校验图上的实际生效配置。Args: graph。"""
    nodes = [
        node.model_copy(
            update={
                "config": registry.get(node.operator)
                .CONFIG_MODEL.model_validate(node.config)
                .model_dump(mode="json")
            }
        )
        for node in graph.nodes
    ]
    return graph.model_copy(update={"nodes": nodes})


def computation_key(graph: PipelineGraph) -> str:
    """只按冻结的算子、配置和端口连接标识整张计算图。Args: graph。"""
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
    """草稿只在能够还原实际参数时提供计算标识。Args: graph。"""
    try:
        frozen = frozen_graph(graph)
    except (ValidationError, OperatorRegistryError):
        return ""
    return computation_key(frozen)
