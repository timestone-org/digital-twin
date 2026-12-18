"""流水线图的线形：节点、边、整张图。它同时是落库形态与导出件形态。

⚠ **边必须带端口**：只记两端节点的话，上游有两个节点都产出同名端口时，用户在
画布上无从表达要连哪一路（docs/MODELING_DESIGN.md D4）。
"""

from typing import Annotated, Any, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from platform_server.apps.modeling.protocols import ObservationKind

# 图的线形版本。改形状要升它，导入时按它分派
GRAPH_FORMAT_VERSION = "1.0"
OBSERVATION_FORMAT_VERSION = "1.1"
GRAPH_VERSIONS = (GRAPH_FORMAT_VERSION, OBSERVATION_FORMAT_VERSION)
MAX_OBSERVATIONS = 32

ColumnKey = Annotated[str, Field(min_length=1, max_length=256)]
# 一张图最多几个节点 / 几条边。⚠ 无界的数组入参就是一次 OOM
MAX_NODES = 200
MAX_EDGES = 400
MAX_NODE_ID = 64
# 节点 ID 参与对象存储键与导出文件名拼接，只允许 ASCII 字母数字与 _/-
NODE_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"


class NodePosition(BaseModel):
    """节点在画布上的位置。只影响观感，不参与任何寻址。"""

    model_config = ConfigDict(extra="forbid")

    left: float = Field(default=0.0, allow_inf_nan=False)
    top: float = Field(default=0.0, allow_inf_nan=False)


class GraphNode(BaseModel):
    """图上的一个算子实例。

    ⚠ `alias` **只做展示**：上下文寻址、边的两端、节点级执行记录一律用 `id`。
    参考实现拿 alias 当上下文主键却不给唯一约束，两个同名节点会静默互相覆盖
    输出（设计文档 D5）。
    """

    model_config = ConfigDict(extra="forbid")

    id: str = Field(
        min_length=1, max_length=MAX_NODE_ID, pattern=NODE_ID_PATTERN
    )
    operator: str = Field(min_length=1, max_length=MAX_NODE_ID)
    alias: str = Field(default="", max_length=128)
    config: dict[str, Any] = Field(default_factory=dict[str, Any])
    position: NodePosition = NodePosition()


class GraphEdge(BaseModel):
    """一条数据流。两端都必须指明端口名。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=MAX_NODE_ID)
    from_node: str = Field(min_length=1, max_length=MAX_NODE_ID)
    from_port: str = Field(min_length=1, max_length=MAX_NODE_ID)
    to_node: str = Field(min_length=1, max_length=MAX_NODE_ID)
    to_port: str = Field(min_length=1, max_length=MAX_NODE_ID)


class GraphObservation(BaseModel):
    """画布上只读的单源观察，不参加训练或发布。"""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    id: str = Field(min_length=1, max_length=MAX_NODE_ID)
    kind: ObservationKind
    source_node: str = Field(min_length=1, max_length=MAX_NODE_ID)
    source_port: str = Field(min_length=1, max_length=MAX_NODE_ID)
    columns: list[ColumnKey] = Field(default_factory=list[str], max_length=2)
    position: NodePosition = NodePosition()


class PipelineGraph(BaseModel):
    """一张完整的流水线图。整体保存、整体校验、整体运行。"""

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
        """历史图不写新字段，新图必须显式保存观察数组。"""
        if self.format_version not in GRAPH_VERSIONS:
            raise ValueError("不支持的流水线图格式版本")
        if self.format_version == OBSERVATION_FORMAT_VERSION:
            if self.observations is None:
                raise ValueError("新版流水线图必须包含观察节点数组")
        elif "observations" in self.model_fields_set:
            raise ValueError("观察节点需要使用 1.1 版流水线图")
        return self

    def node_by_id(self) -> dict[str, GraphNode]:
        """按 id 索引节点。重复 id 由图校验拦，这里只取最后一个。"""
        return {node.id: node for node in self.nodes}
