"""工作流建议的输入与输出线形。"""

import uuid
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints

GraphKey = Annotated[str, StringConstraints(min_length=1, max_length=64)]
CheckText = Annotated[str, StringConstraints(min_length=1, max_length=260)]


class WorkflowPayload(BaseModel):
    """有界的工作流建议载荷。"""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class WorkflowNode(WorkflowPayload):
    """草稿中的一个算子实例。"""

    id: GraphKey
    operator: GraphKey
    alias: str = Field(max_length=128)
    config: dict[str, JsonValue] = Field(max_length=80)


class WorkflowEdge(WorkflowPayload):
    """连接两个具名端口的一条线。"""

    id: GraphKey
    from_node: GraphKey
    from_port: GraphKey
    to_node: GraphKey
    to_port: GraphKey


class WorkflowGraph(WorkflowPayload):
    """不含浏览器布局的计算图。"""

    nodes: list[WorkflowNode] = Field(max_length=200)
    edges: list[WorkflowEdge] = Field(max_length=400)


class WorkflowMessage(WorkflowPayload):
    """对话历史中的一条文本。"""

    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=3200)


class WorkflowProposalIn(WorkflowPayload):
    """针对已授权工作流生成建议的请求。"""

    pipeline_id: uuid.UUID
    prompt: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=2400),
    ]
    history: list[WorkflowMessage] = Field(max_length=8)
    graph: WorkflowGraph
    run_id: uuid.UUID | None
    baseline_run_id: uuid.UUID | None = None


class WorkflowProposal(WorkflowGraph):
    """供浏览器校验和预览的候选工作流。"""

    summary: str = Field(min_length=1, max_length=300)
    checks: list[CheckText] = Field(max_length=8)


class WorkflowProposalOut(WorkflowPayload):
    """独立工作流对话框的一次回复。"""

    reply: str = Field(min_length=1, max_length=3200)
    proposal: WorkflowProposal | None
