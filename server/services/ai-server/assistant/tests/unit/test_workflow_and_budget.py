"""工作流证据反馈、算子图拓扑校验与上下文必留消息边界。"""

import uuid
from types import SimpleNamespace
from typing import Any, cast

import pytest
from langchain_core.messages import (
    AIMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)

from ai_assistant.apps.chat.services.context_budget import (
    required_messages,
    tokens_of,
)
from ai_assistant.apps.chat.services.context_tags import (
    IMAGE_CALL_ID,
    STATE_SLOT,
)
from ai_assistant.apps.workflow.catalog import (
    OperatorPort,
    OperatorSpec,
    _parameter,
    graph_is_supported,
)
from ai_assistant.apps.workflow.errors import (
    WorkflowEvidenceNotFound,
    WorkflowRunNotFinished,
)
from ai_assistant.apps.workflow.feedback import (
    _project_graph,
    read_feedback,
    reraise_evidence,
    saved_compute_key,
)
from ai_assistant.apps.workflow.schemas import (
    WorkflowEdge,
    WorkflowGraph,
    WorkflowNode,
    WorkflowProposalIn,
)
from ai_assistant.upstream.platform import PlatformClient, PlatformUnavailable
from lib.errors import PermissionDenied, Unauthenticated


def _operators() -> list[OperatorSpec]:
    return [
        OperatorSpec(
            code="src",
            name="来源",
            description="读取数据",
            category="source",
            inputs=[],
            outputs=[
                OperatorPort(name="out", contract="frame@v1", is_required=False)
            ],
        ),
        OperatorSpec(
            code="model",
            name="模型",
            description="训练模型",
            category="train",
            inputs=[
                OperatorPort(name="in", contract="frame@v1", is_required=True)
            ],
            outputs=[
                OperatorPort(name="out", contract="frame@v1", is_required=False)
            ],
        ),
    ]


def _proposal(pipeline_id: uuid.UUID, run_id: uuid.UUID) -> WorkflowProposalIn:
    return WorkflowProposalIn(
        pipeline_id=pipeline_id,
        run_id=run_id,
        prompt="检查运行结果",
        history=[],
        graph=WorkflowGraph(
            nodes=[WorkflowNode(id="n1", operator="src", alias="", config={})],
            edges=[],
        ),
    )


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (401, Unauthenticated),
        (403, PermissionDenied),
        (404, WorkflowEvidenceNotFound),
        (503, PlatformUnavailable),
    ],
    ids=["401", "403", "404", "503"],
)
def test_reraise_evidence_preserves_auth_and_missing_semantics(
    status: int, expected: type[Exception]
) -> None:
    error = PlatformUnavailable("upstream failed", upstream_status=status)
    with pytest.raises(expected):
        reraise_evidence(error)


def test_project_graph_and_saved_compute_key_reject_malformed_inputs() -> None:
    current = WorkflowGraph(
        nodes=[WorkflowNode(id="n1", operator="src", alias="", config={})],
        edges=[],
    )
    assert _project_graph({"nodes": "not-list"}) is None
    assert _project_graph({"nodes": ["bad-node"]}) is None
    assert _project_graph({"nodes": [{"id": "n1"}]}) is None
    assert saved_compute_key("not-a-dict", current) is None


async def test_read_feedback_rejects_errors_bad_shapes_and_unfinished() -> None:
    pipeline_id = uuid.uuid4()
    run_id = uuid.uuid4()
    request = _proposal(pipeline_id, run_id)

    async def fail_404(_h: object, _r: object) -> object:
        raise PlatformUnavailable("missing", upstream_status=404)

    platform = cast("PlatformClient", SimpleNamespace(workflow_run=fail_404))
    with pytest.raises(WorkflowEvidenceNotFound):
        await read_feedback(platform, {}, request, run_id, None)

    async def bad_run(_h: object, _r: object) -> object:
        return {"unexpected": True}

    platform = cast("PlatformClient", SimpleNamespace(workflow_run=bad_run))
    with pytest.raises(PlatformUnavailable, match="摘要无法识别"):
        await read_feedback(platform, {}, request, run_id, None)

    async def running_run(_h: object, _r: object) -> dict[str, Any]:
        return {
            "pipeline_id": str(pipeline_id),
            "status": "running",
            "graph": {},
            "computation_key": "k1",
        }

    platform = cast("PlatformClient", SimpleNamespace(workflow_run=running_run))
    with pytest.raises(WorkflowRunNotFinished):
        await read_feedback(platform, {}, request, run_id, None)


async def _succeeded_run(pipeline_id: uuid.UUID) -> dict[str, Any]:
    return {
        "pipeline_id": str(pipeline_id),
        "status": "succeeded",
        "graph": {
            "nodes": [
                {"id": "n1", "operator": "src", "alias": "", "config": {}}
            ],
            "edges": [],
        },
        "computation_key": "k1",
    }


async def test_read_feedback_rejects_steps_auth_and_shape_errors() -> None:
    pipeline_id, run_id = uuid.uuid4(), uuid.uuid4()
    request = _proposal(pipeline_id, run_id)

    async def done_run(_h: object, _r: object) -> dict[str, Any]:
        return await _succeeded_run(pipeline_id)

    async def steps_403(_h: object, _r: object) -> object:
        raise PlatformUnavailable("denied", upstream_status=403)

    platform = cast(
        "PlatformClient",
        SimpleNamespace(
            workflow_run=done_run, workflow_operator_results=steps_403
        ),
    )
    with pytest.raises(PermissionDenied):
        await read_feedback(platform, {}, request, run_id, None)

    async def bad_steps(_h: object, _r: object) -> object:
        return {"run_id": "invalid"}

    platform = cast(
        "PlatformClient",
        SimpleNamespace(
            workflow_run=done_run, workflow_operator_results=bad_steps
        ),
    )
    with pytest.raises(PlatformUnavailable, match="逐算子结果无法识别"):
        await read_feedback(platform, {}, request, run_id, None)


async def test_read_feedback_rejects_mismatched_snapshot_and_steps() -> None:
    pipeline_id, run_id = uuid.uuid4(), uuid.uuid4()
    request = _proposal(pipeline_id, run_id)

    async def done_run(_h: object, _r: object) -> dict[str, Any]:
        return await _succeeded_run(pipeline_id)

    async def mismatched_steps(_h: object, _r: object) -> dict[str, Any]:
        return {
            "run_id": str(run_id),
            "pipeline_id": str(pipeline_id),
            "status": "failed",
            "row_count": 10,
            "is_source_truncated": False,
            "steps": [],
        }

    platform = cast(
        "PlatformClient",
        SimpleNamespace(
            workflow_run=done_run, workflow_operator_results=mismatched_steps
        ),
    )
    with pytest.raises(PlatformUnavailable, match="不一致"):
        await read_feedback(platform, {}, request, run_id, None)


async def test_read_feedback_omits_empty_step_metrics_map() -> None:
    pipeline_id = uuid.uuid4()
    run_id = uuid.uuid4()
    request = _proposal(pipeline_id, run_id)

    async def done_run(_h: object, _r: object) -> dict[str, Any]:
        return await _succeeded_run(pipeline_id)

    async def ok_steps(_h: object, _r: object) -> dict[str, Any]:
        return {
            "run_id": str(run_id),
            "pipeline_id": str(pipeline_id),
            "status": "succeeded",
            "row_count": 5,
            "is_source_truncated": False,
            "steps": [
                {
                    "node_id": "n1",
                    "operator": "src",
                    "status": "succeeded",
                    "duration_ms": 12,
                    "has_preview": True,
                    "is_preview_truncated": False,
                    "is_metrics_truncated": False,
                    "failure_category": None,
                    "evaluation_sample_key": None,
                    "metrics": {},
                }
            ],
        }

    platform = cast(
        "PlatformClient",
        SimpleNamespace(
            workflow_run=done_run, workflow_operator_results=ok_steps
        ),
    )
    feedback = await read_feedback(platform, {}, request, run_id, "k1")
    assert feedback is not None
    assert feedback.evidence["operator_metrics"] == {}
    assert feedback.evidence["matches_current_graph"] is True


def test_catalog_parameter_projection_handles_nested_and_deep_schemas() -> None:
    assert _parameter("plain-scalar") == "plain-scalar"
    deep = {"type": "object", "items": {"type": "string"}}
    assert _parameter(deep, depth=8) == {}
    projected = _parameter(
        {
            "type": "object",
            "items": {"type": "number"},
            "additionalProperties": {"type": "boolean"},
            "oneOf": [{"type": "string"}, {"type": "integer"}],
        }
    )
    assert isinstance(projected, dict)
    assert projected["items"] == {"type": "number"}
    assert projected["oneOf"] == [{"type": "string"}, {"type": "integer"}]


def test_graph_is_supported_enforces_edge_uniqueness_ports_and_dag() -> None:
    ops = _operators()
    n1 = WorkflowNode(id="n1", operator="src", alias="", config={})
    n2 = WorkflowNode(id="n2", operator="model", alias="", config={})
    valid_edge = WorkflowEdge(
        id="e1", from_node="n1", from_port="out", to_node="n2", to_port="in"
    )
    assert graph_is_supported(
        WorkflowGraph(nodes=[n1, n2], edges=[valid_edge]), ops
    )
    assert not graph_is_supported(
        WorkflowGraph(nodes=[n1, n2], edges=[valid_edge, valid_edge]), ops
    )
    dup_target = WorkflowEdge(
        id="e2", from_node="n1", from_port="out", to_node="n2", to_port="in"
    )
    assert not graph_is_supported(
        WorkflowGraph(nodes=[n1, n2], edges=[valid_edge, dup_target]), ops
    )
    missing_src = WorkflowEdge(
        id="e3", from_node="ghost", from_port="out", to_node="n2", to_port="in"
    )
    assert not graph_is_supported(
        WorkflowGraph(nodes=[n1, n2], edges=[missing_src]), ops
    )
    m1 = WorkflowNode(id="m1", operator="model", alias="", config={})
    m2 = WorkflowNode(id="m2", operator="model", alias="", config={})
    cycle = [
        WorkflowEdge(
            id="c1", from_node="m1", from_port="out", to_node="m2", to_port="in"
        ),
        WorkflowEdge(
            id="c2", from_node="m2", from_port="out", to_node="m1", to_port="in"
        ),
    ]
    assert not graph_is_supported(
        WorkflowGraph(nodes=[m1, m2], edges=cycle), ops
    )


def test_context_budget_tokens_and_required_messages_keep_tool_batch() -> None:
    msg_with_str_block = HumanMessage(
        content=["hello", {"type": "text", "text": "x"}]
    )
    assert tokens_of([msg_with_str_block]) > 8

    sys_msg = SystemMessage(content="rules")
    state_msg = HumanMessage(
        content="state", additional_kwargs={STATE_SLOT: True}
    )
    old_user = HumanMessage(content="old")
    latest_user = HumanMessage(content="latest")
    ai_plain = AIMessage(content="thinking")
    ai_call = AIMessage(
        content="",
        tool_calls=[{"id": "call-1", "name": "lookup", "args": {}}],
    )
    tool_reply = ToolMessage(content="ok", tool_call_id="call-1")
    img_reply = HumanMessage(
        content="img", additional_kwargs={IMAGE_CALL_ID: "call-1"}
    )
    kept = required_messages(
        [
            sys_msg,
            state_msg,
            old_user,
            latest_user,
            ai_plain,
            ai_call,
            tool_reply,
            img_reply,
        ],
        pinned_text=None,
    )
    assert kept == [
        sys_msg,
        state_msg,
        latest_user,
        ai_call,
        tool_reply,
        img_reply,
    ]
    assert required_messages([sys_msg, state_msg], pinned_text=None) == [
        sys_msg,
        state_msg,
    ]
