"""定义流水线图的节点、边、观察节点与整图契约。"""

from typing import Annotated, Any, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from platform_server.apps.modeling.protocols import ObservationKind

GRAPH_FORMAT_VERSION = "1.0"  # 基础流水线图格式版本
OBSERVATION_FORMAT_VERSION = "1.1"  # 含观察节点的流水线图格式版本
# 支持的流水线图格式版本集合
GRAPH_VERSIONS = (GRAPH_FORMAT_VERSION, OBSERVATION_FORMAT_VERSION)
MAX_OBSERVATIONS = 32  # 单张图最大观察节点数

ColumnKey = Annotated[str, Field(min_length=1, max_length=256)]
MAX_NODES = 200  # 单张图最大算子节点数
MAX_EDGES = 400  # 单张图最大连线数
MAX_NODE_ID = 64  # 节点标识最大长度
NODE_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"  # 节点标识允许格式


class NodePosition(BaseModel):
    """节点在画布上的展示位置。"""

    model_config = ConfigDict(extra="forbid")

    left: float = Field(default=0.0, allow_inf_nan=False)
    top: float = Field(default=0.0, allow_inf_nan=False)


class GraphNode(BaseModel):
    """流水线图中的单个算子实例，以 id 作为唯一标识，alias 仅用于展示。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(
        min_length=1, max_length=MAX_NODE_ID, pattern=NODE_ID_PATTERN
    )
    operator: str = Field(min_length=1, max_length=MAX_NODE_ID)
    alias: str = Field(default="", max_length=128)
    config: dict[str, Any] = Field(default_factory=dict[str, Any])
    position: NodePosition = NodePosition()


class GraphEdge(BaseModel):
    """流水线图中连接两个节点端口的数据流。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=MAX_NODE_ID)
    from_node: str = Field(min_length=1, max_length=MAX_NODE_ID)
    from_port: str = Field(min_length=1, max_length=MAX_NODE_ID)
    to_node: str = Field(min_length=1, max_length=MAX_NODE_ID)
    to_port: str = Field(min_length=1, max_length=MAX_NODE_ID)


class GraphObservation(BaseModel):
    """画布上只读的单源观察节点，不参与训练或发布。"""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    id: str = Field(min_length=1, max_length=MAX_NODE_ID)
    kind: ObservationKind
    source_node: str = Field(min_length=1, max_length=MAX_NODE_ID)
    source_port: str = Field(min_length=1, max_length=MAX_NODE_ID)
    columns: list[ColumnKey] = Field(default_factory=list[str], max_length=2)
    position: NodePosition = NodePosition()


class PipelineGraph(BaseModel):
    """表示一张完整的流水线图。"""

    model_config = ConfigDict(extra="forbid")

    format_version: str = GRAPH_FORMAT_VERSION
    nodes: list[GraphNode] = Field(
        default_factory=list[GraphNode], max_length=MAX_NODES
    )
    edges: list[GraphEdge] = Field(
        default_factory=list[GraphEdge], max_length=MAX_EDGES
    )

    observations: list[GraphObservation] | None = Field(
        default=None,
        max_length=MAX_OBSERVATIONS,
        exclude_if=lambda value: value is None,
    )

    @model_validator(mode="after")
    def validate_observation_version(self) -> Self:
        """校验流水线图格式版本与观察节点字段的一致性。"""
        if self.format_version not in GRAPH_VERSIONS:
            raise ValueError("不支持的流水线图格式版本")
        if self.format_version == OBSERVATION_FORMAT_VERSION:
            if self.observations is None:
                raise ValueError("新版流水线图必须包含观察节点数组")
        elif "observations" in self.model_fields_set:
            raise ValueError("观察节点需要使用 1.1 版流水线图")
        return self

    def node_by_id(self) -> dict[str, GraphNode]:
        """按节点标识构建节点映射。"""
        return {node.id: node for node in self.nodes}
