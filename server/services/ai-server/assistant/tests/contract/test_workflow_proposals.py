"""工作流助手的独立权限、算子目录及运行反馈契约。"""

import asyncio
import json
from collections.abc import Iterable
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from langchain_core.messages import AIMessage
from starlette.types import Message, Scope

from ai_assistant.app import build_app
from ai_assistant.settings import Settings

PATH = "/api/v1/assistant/workflow-proposals:generate"  # 建议生成接口路径
PIPELINE = "93f7c1c5-3455-44f9-8131-92de3d147813"  # 测试用建模流水线标识
OTHER = "9210c950-95ac-45bf-ada6-9f1ef4426437"  # 测试用其他流水线标识
RUN = "4c7c1c5a-6018-4a6f-a069-a60c9267c195"  # 测试用运行记录标识
BASELINE = "fd0bf8a4-0ac2-477f-9da0-709cedea5899"  # 测试用基线运行标识
CODES = ("modeling:view", "modeling:manage")  # 工作流建议所需权限码
STREAM_HEADERS = {"Accept": "text/event-stream"}  # 事件流响应请求头


def _node() -> dict[str, object]:
    """构造测试用工作流节点数据。"""
    return {
        "id": "source",
        "operator": "source_demo",
        "alias": "样例",
        "config": {"dataset": "qa", "apiKey": "fixture-credential"},
    }


def _operator() -> dict[str, object]:
    """构造测试用建模算子目录项。"""
    return {
        "code": "source_demo",
        "name": "样例数据源",
        "description": "读取固定样例",
        "category": "source",
        "inputs": [],
        "outputs": [
            {"name": "out", "contract": "frame@v1", "is_required": True}
        ],
        "config_schema": {"properties": {"dataset": {"type": "string"}}},
    }


def _body(*, run_id: str | None = RUN) -> dict[str, object]:
    """构造工作流建议请求体。Args: run_id。"""
    return {
        "pipeline_id": PIPELINE,
        "prompt": "说明当前工作流",
        "history": [],
        "graph": {"nodes": [_node()], "edges": []},
        "run_id": run_id,
    }


def _proposal(code: str = "source_demo") -> dict[str, object]:
    """构造模型返回的工作流建议响应。Args: code。"""
    return {
        "reply": "可以保留取数步骤。",
        "proposal": {
            "summary": "样例工作流",
            "nodes": [
                {**_node(), "operator": code, "config": {"dataset": "qa"}}
            ],
            "edges": [],
            "checks": ["核对取数行数"],
        },
    }


def _run(pipeline: str) -> dict[str, object]:
    """构造测试用建模运行记录。Args: pipeline。"""
    return {
        "pipeline_id": pipeline,
        "status": "succeeded",
        "row_count": 30,
        "is_source_truncated": False,
        "graph": {"nodes": [{**_node(), "position": {"left": 2}}], "edges": []},
        "nodes": [
            {
                "node_id": "source",
                "operator": "source_demo",
                "status": "succeeded",
                "duration_ms": 30,
                "has_preview": True,
            }
        ],
    }


def _step(node_id: str = "source") -> dict[str, object]:
    """构造测试用算子步骤结果。Args: node_id。"""
    return {
        "node_id": node_id,
        "operator": "source_demo",
        "status": "succeeded",
        "duration_ms": 30,
        "has_preview": True,
        "is_preview_truncated": False,
        "is_metrics_truncated": False,
        "failure_category": None,
        "evaluation_sample_key": None,
        "metrics": {"out.rmse": 0.5},
        "head": [["row-secret"]],
    }


def _batch(
    run_id: str, pipeline: str, *, step_ids: Iterable[str] = ("source",)
) -> dict[str, object]:
    """构造运行算子结果批次。Args: run_id, pipeline, step_ids。"""
    return {
        "run_id": run_id,
        "pipeline_id": pipeline,
        "status": "succeeded",
        "row_count": 30,
        "is_source_truncated": False,
        "steps": [_step(node_id) for node_id in step_ids],
    }


def _fixture_data(pipeline: str) -> dict[str, object]:
    """构造模拟平台只读接口响应表。Args: pipeline。"""
    base = "/api/v1/platform"
    return {
        f"{base}/modeling-pipelines/{PIPELINE}": {"id": PIPELINE},
        f"{base}/modeling-operators": [_operator()],
        f"{base}/modeling-runs/{RUN}": _run(pipeline),
        f"{base}/modeling-runs/{RUN}/operator-results": _batch(RUN, pipeline),
        f"{base}/modeling-runs/{BASELINE}": _run(pipeline),
        f"{base}/modeling-runs/{BASELINE}/operator-results": _batch(
            BASELINE, pipeline, step_ids=(f"step-{i}" for i in range(8))
        ),
    }


def _arrange(
    settings: Settings,
    payload: dict[str, object],
    pipeline: str,
    *,
    fixture_data: dict[str, object] | None = None,
):
    """装配测试应用、模拟模型与模拟平台传输。

    Args: settings, payload, pipeline, fixture_data。
    """
    app = build_app(settings)
    responder = SimpleNamespace(
        respond=AsyncMock(return_value=AIMessage(content=json.dumps(payload)))
    )
    container = app.state.container
    app.state.container = replace(container, workflow_model=responder)
    calls: list[httpx.Request] = []
    data = _fixture_data(pipeline) if fixture_data is None else fixture_data

    def answer(request: httpx.Request) -> httpx.Response:
        """返回预置的模拟平台响应。Args: request。"""
        calls.append(request)
        path = request.url.path
        assert request.method == "GET"
        assert path in data
        return httpx.Response(200, json={"data": data[path]})

    container.platform.use_transport(httpx.MockTransport(answer))
    return app, responder, calls


@pytest.mark.parametrize("accept", ["application/json", "text/event-stream"])
@pytest.mark.parametrize(
    ("codes", "status"),
    [
        (None, 401),
        (("assistant:use",), 403),
        (("modeling:view",), 403),
        (("modeling:manage",), 403),
    ],
)
async def test_workflow_proposals_require_both_modeling_permissions(
    settings: Settings,
    sign,
    codes: Iterable[str] | None,
    status: int,
    accept: str,
) -> None:
    """验证工作流建议接口同时校验两项建模权限。

    Args: settings, sign, codes, status, accept。
    """
    app, model, calls = _arrange(settings, _proposal(), PIPELINE)
    headers = sign(codes) if codes is not None else {}
    headers["Accept"] = accept
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(PATH, json=_body(), headers=headers)
    assert response.status_code == status
    model.respond.assert_not_awaited()
    assert calls == []


async def test_workflow_proposal_uses_signed_reads_and_aggregate_feedback(
    settings: Settings,
    sign,
) -> None:
    """验证工作流建议透传签名只读请求并仅传聚合反馈。Args: settings, sign。"""
    proposal = _proposal()
    app, model, calls = _arrange(settings, proposal, PIPELINE)
    headers = sign(CODES)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(PATH, json=_body(), headers=headers)
    assert response.status_code == 200
    assert response.json()["data"] == proposal
    assert len(calls) == 4
    assert all(
        one.headers["x-auth-sig"] == headers["X-Auth-Sig"] for one in calls
    )
    assert all("x-service-key" not in one.headers for one in calls)
    assert model.respond.await_args.kwargs["tools"] == ()
    prompt = model.respond.await_args.kwargs["messages"][-1].content
    evidence = json.loads(prompt)
    assert "fixture-credential" not in prompt
    assert "row-secret" not in prompt
    assert evidence["run_feedback"]["matches_current_graph"] is True
    assert (
        evidence["run_feedback"]["operator_metrics"]["source"]["out.rmse"]
        == 0.5
    )
    assert evidence["operator_catalog"][0]["code"] == "source_demo"


async def test_workflow_proposal_receives_all_baseline_steps(
    settings: Settings,
    sign,
) -> None:
    """验证工作流建议完整携带基线运行的全部算子步骤。Args: settings, sign。"""
    app, model, calls = _arrange(settings, _proposal(), PIPELINE)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            PATH,
            json={**_body(), "baseline_run_id": BASELINE},
            headers=sign(CODES),
        )
    assert response.status_code == 200
    evidence = json.loads(
        model.respond.await_args.kwargs["messages"][-1].content
    )
    assert evidence["run_feedback"]["run_id"] == RUN
    assert evidence["baseline_feedback"]["run_id"] == BASELINE
    assert {
        item["node_id"] for item in evidence["baseline_feedback"]["operators"]
    } == {f"step-{i}" for i in range(8)}
    assert set(evidence["baseline_feedback"]["operator_metrics"]) == {
        f"step-{i}" for i in range(8)
    }
    paths = {str(call.url.path) for call in calls}
    assert not any("/nodes/" in path for path in paths)
    assert sum(path.endswith("/operator-results") for path in paths) == 2


@pytest.mark.parametrize("is_matching", [True, False])
async def test_saved_compute_key_only_applies_to_the_saved_draft(
    settings: Settings, sign, is_matching: bool
) -> None:
    """验证已保存计算键仅匹配已保存草稿。Args: settings, sign, is_matching。"""
    base = "/api/v1/platform"
    saved_graph = {"nodes": [_node()], "edges": []}
    frozen_graph = {
        "nodes": [{**_node(), "config": {"dataset": "qa", "limit": 10}}],
        "edges": [],
    }
    key = "b" * 64
    fixtures = {
        **_fixture_data(PIPELINE),
        f"{base}/modeling-pipelines/{PIPELINE}": {
            "graph": saved_graph,
            "computation_key": key,
        },
        f"{base}/modeling-runs/{RUN}": {
            **_run(PIPELINE),
            "graph": frozen_graph,
            "computation_key": key,
        },
    }
    graph = (
        saved_graph
        if is_matching
        else {
            "nodes": [{**_node(), "config": {"dataset": "changed"}}],
            "edges": [],
        }
    )
    app, model, _ = _arrange(
        settings, _proposal(), PIPELINE, fixture_data=fixtures
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            PATH, json={**_body(), "graph": graph}, headers=sign(CODES)
        )
    assert response.status_code == 200
    evidence = json.loads(
        model.respond.await_args.kwargs["messages"][-1].content
    )
    assert evidence["run_feedback"]["matches_current_graph"] is is_matching


async def test_workflow_proposal_rejects_foreign_run_before_calling_model(
    settings: Settings,
    sign,
) -> None:
    """验证跨流水线运行记录在调用模型前被拒绝。Args: settings, sign。"""
    app, model, calls = _arrange(settings, _proposal(), OTHER)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(PATH, json=_body(), headers=sign(CODES))
    assert response.status_code == 404
    model.respond.assert_not_awaited()
    assert not any("operator-results" in one.url.path for one in calls)


async def test_workflow_proposal_rejects_unregistered_model_output(
    settings: Settings,
    sign,
) -> None:
    """验证模型输出未注册算子时返回上游异常错误。Args: settings, sign。"""
    app, model, calls = _arrange(settings, _proposal("invented"), PIPELINE)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            PATH, json=_body(run_id=None), headers=sign(CODES)
        )
    assert response.status_code == 502
    assert response.json()["code"] == 52215
    assert not any("/modeling-runs/" in one.url.path for one in calls)
    model.respond.assert_awaited_once()


def _frames(response: httpx.Response) -> list[tuple[str, object]]:
    """解析 SSE 响应体为事件名与数据元组列表。Args: response。"""
    frames: list[tuple[str, object]] = []
    for frame in response.text.strip().split("\n\n"):
        event, data = frame.split("\n", maxsplit=1)
        frames.append((event.removeprefix("event: "), json.loads(data[6:])))
    return frames


async def test_workflow_stream_reports_progress_and_the_validated_proposal(
    settings: Settings, sign
) -> None:
    """验证流式接口上报进度并输出校验后的建议结果。Args: settings, sign。"""
    proposal = _proposal()
    app, model, _ = _arrange(settings, proposal, PIPELINE)
    model.respond.return_value.additional_kwargs["reasoning_content"] = (
        "private provider reasoning"
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            PATH, json=_body(), headers={**sign(CODES), **STREAM_HEADERS}
        )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["x-accel-buffering"] == "no"
    assert _frames(response) == [
        ("step", {"phase": "reading_context"}),
        ("step", {"phase": "waiting_for_model"}),
        ("step", {"phase": "validating"}),
        ("turn.done", proposal),
    ]


async def test_workflow_stream_reports_graph_failure_as_terminal_error(
    settings: Settings, sign
) -> None:
    """验证流式接口在图校验失败时输出终态错误事件。Args: settings, sign。"""
    app, _, _ = _arrange(settings, _proposal("invented"), PIPELINE)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            PATH, json=_body(), headers={**sign(CODES), **STREAM_HEADERS}
        )
    frames = _frames(response)
    assert [name for name, _ in frames] == ["step", "step", "step", "error"]
    error = frames[-1][1]
    assert isinstance(error, dict)
    assert error["code"] == 52215
    assert error["trace_id"]


async def test_workflow_stream_reports_progress_and_cancels_on_disconnect(
    settings: Settings, sign
) -> None:
    """验证流式接口在客户端断开时取消模型调用。Args: settings, sign。"""
    app, model, _ = _arrange(settings, _proposal(), PIPELINE)
    waiting, started, cancelled = (
        asyncio.Event(),
        asyncio.Event(),
        asyncio.Event(),
    )
    headers = {
        **sign(CODES),
        **STREAM_HEADERS,
        "Content-Type": "application/json",
    }
    scope: Scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "method": "POST",
        "path": PATH,
        "query_string": b"",
        "headers": [
            (name.lower().encode(), value.encode())
            for name, value in headers.items()
        ],
    }
    consume_body = iter([json.dumps(_body()).encode()])

    async def receive() -> Message:
        """模拟 ASGI 请求体发送与连接断开事件。"""
        body = next(consume_body, None)
        if body is not None:
            return {"type": "http.request", "body": body}
        await waiting.wait()
        await started.wait()
        return {"type": "http.disconnect"}

    async def send(message: Message) -> None:
        """监听 SSE 进度事件并触发断开信号。Args: message。"""
        if b"waiting_for_model" in message.get("body", b""):
            waiting.set()

    async def respond(**_kwargs: object) -> None:
        """模拟可被取消的模型异步调用。Args: _kwargs。"""
        started.set()
        try:
            await asyncio.Future[None]()
        finally:
            cancelled.set()

    model.respond.side_effect = respond
    await asyncio.wait_for(app(scope, receive, send), timeout=3)
    assert cancelled.is_set()
    model.respond.assert_awaited_once()


@pytest.mark.parametrize(
    "reply",
    [
        "想分析哪个指标？",
        '{"reply":"想分析哪个指标？"}',
        '```json\n{"reply":"想分析哪个指标？"}\n```',
        "<think>private provider reasoning</think>想分析哪个指标？",
    ],
)
async def test_workflow_accepts_dialogue_without_a_graph_proposal(
    settings: Settings, sign, reply: str
) -> None:
    """验证接口接受不含工作流提案的纯对话回复。Args: settings, sign, reply。"""
    app, model, _ = _arrange(settings, _proposal(), PIPELINE)
    model.respond.return_value = AIMessage(content=reply)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(PATH, json=_body(), headers=sign(CODES))
    assert response.status_code == 200
    assert response.json()["data"] == {
        "reply": "想分析哪个指标？",
        "proposal": None,
    }


@pytest.mark.parametrize(
    "reply",
    [
        '{"reply":"建议", "proposal":',
        '```json\n{"reply":"想分析哪个指标？"}',
        "<think>unfinished provider reasoning",
        "分析" * 1601,
    ],
)
async def test_workflow_rejects_incomplete_or_oversized_model_replies(
    settings: Settings, sign, reply: str
) -> None:
    """验证接口拒绝不完整或超长的模型回复。Args: settings, sign, reply。"""
    app, model, _ = _arrange(settings, _proposal(), PIPELINE)
    model.respond.return_value = AIMessage(content=reply)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(PATH, json=_body(), headers=sign(CODES))
    assert response.status_code == 502
    assert response.json()["code"] == 52215
