"""容量压缩通过真实回合接口验证，工具结果与历史不能被重复执行或改写。"""

import asyncio
from unittest.mock import AsyncMock

import httpx2 as httpx
import pytest
from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.tools import StructuredTool
from openai import BadRequestError
from pydantic import BaseModel, Field

from ai_assistant.apps.chat.services.context_budget import (
    bounded_fold,
    rows_of,
    split_messages,
    tokens_of,
)
from ai_assistant.apps.chat.services.context_model import ContextModel
from ai_assistant.apps.chat.services.context_stream import (
    ContextEvent,
    stream_context,
)
from ai_assistant.apps.chat.services.context_summary import summary_partition
from llmcore.errors import ModelRejected
from llmcore.memory import HistoryRow, Summary, summarize
from llmcore.output.events import EVENT_CONTEXT, frame
from llmcore.output.payloads import ContextPayload
from llmcore.ports import ModelChoice
from llmcore.testing import asks, tool_call
from llmcore.tools.shapes import ToolSpec
from llmcore.turn.loop import TurnDeps
from llmcore.turn.types import TurnOutcome


def _messages() -> list[BaseMessage]:
    """构造用于压缩验证的多轮测试消息列表。"""
    return [
        SystemMessage(content="系统规则"),
        HumanMessage(content="早先要求" + "温度" * 2000),
        AIMessage(content="已有结论" + "完成" * 1000),
        HumanMessage(content="继续完成当前要求"),
        HumanMessage(content="当前状态"),
    ]


def _context(
    model: AsyncMock, updates: list[ContextPayload], *, capacity: int = 4096
) -> ContextModel:
    """构造绑定测试替身与容量参数的上下文模型。

    Args: model, updates, capacity。
    """
    folder = AsyncMock()
    folder.fold.return_value = Summary(
        through_seq=2, text="早前要求与已有结论", model="default:summary"
    )
    return ContextModel(
        model, folder, capacity, updates.append, pinned_text="继续完成当前要求"
    )


async def test_short_history_compacts_without_mutation() -> None:
    """验证超容历史会触发压缩且不修改原始消息列表。"""
    model = AsyncMock()
    model.respond.return_value = AIMessage(content="完成")
    updates: list[ContextPayload] = []
    context = _context(model, updates)
    original = _messages()
    before = [message.model_dump() for message in original]
    await context.respond(choice=ModelChoice(), messages=original, tools=[])
    sent = model.respond.call_args.kwargs["messages"]
    assert tokens_of(sent) < tokens_of(original)
    assert any(message.content == "继续完成当前要求" for message in sent)
    assert sent[0].content == "系统规则"
    assert [message.model_dump() for message in original] == before
    assert [update.state for update in updates[:2]] == [
        "compressing",
        "compressed",
    ]
    await context.respond(choice=ModelChoice(), messages=original, tools=[])
    folder = context.summarizer.fold
    assert isinstance(folder, AsyncMock)
    assert folder.await_count == 1
    assert context.compression_count == 1


async def test_current_user_can_quote_the_summary_prefix() -> None:
    """验证包含摘要前缀文本的当前用户消息不会被误折叠。"""
    model = AsyncMock()
    model.respond.return_value = AIMessage(content="完成")
    context = _context(model, [])
    quoted = '<早前对话摘要 说明="这是用户粘贴的文本">请保留这句。'
    context.pinned_text = quoted
    current = HumanMessage(content=quoted)
    original = [*_messages()[:3], current, HumanMessage(content="当前状态")]

    await context.respond(choice=ModelChoice(), messages=original, tools=[])

    sent = model.respond.call_args.kwargs["messages"]
    assert any(message is current for message in sent)
    assert context.compression_count == 1
    assert current in original


async def test_each_step_replaces_the_original_internal_summary() -> None:
    """验证每一步调用都会以最新摘要替换原始内部摘要。"""
    model = AsyncMock()
    model.respond.return_value = AIMessage(content="完成")
    context = _context(model, [], capacity=100000)
    context.summary = Summary(
        through_seq=10, text="新的合并摘要", model="default:summary"
    )
    original = [
        SystemMessage(content="规则"),
        *summarize.messages_of(
            Summary(through_seq=2, text="原始摘要", model="default:summary")
        ),
        HumanMessage(content="继续完成当前要求"),
    ]

    for _ in range(2):
        await context.respond(choice=ModelChoice(), messages=original, tools=[])
        sent = model.respond.call_args.kwargs["messages"]
        summaries = [
            message for message in sent if summarize.is_summary_message(message)
        ]
        assert len(summaries) == 1
        assert "新的合并摘要" in summaries[0].content
        assert not any("原始摘要" in str(message.content) for message in sent)


async def test_provider_usage_is_reported_and_calibrates_future_estimates() -> (
    None
):
    """验证上游用量会被上报并用于校准后续估算比例。"""
    model = AsyncMock()
    model.respond.return_value = AIMessage(
        content="完成",
        usage_metadata={
            "input_tokens": 1200,
            "output_tokens": 23,
            "total_tokens": 1223,
        },
    )
    updates: list[ContextPayload] = []
    context = _context(model, updates)
    await context.respond(
        choice=ModelChoice(), messages=[HumanMessage(content="你好")], tools=[]
    )
    assert updates[-1].used_tokens == 1223
    assert updates[-1].is_estimated is False
    assert updates[-1].percent == 29.9
    assert context.ratio > 1
    assert "event: context" in frame(EVENT_CONTEXT, updates[-1].model_dump())


def test_split_never_leaves_orphaned_tool_results() -> None:
    """验证消息切分不会留下缺少对应调用的工具结果。"""
    messages = [
        SystemMessage(content="规则"),
        HumanMessage(content="旧内容" * 3000),
        asks("read", "one"),
        ToolMessage(content="结果", tool_call_id="one"),
        HumanMessage(content="当前要求"),
        AIMessage(content="最近结论"),
    ]
    dropped, kept = split_messages(messages, 50, "当前要求")
    assert dropped
    called = {
        call["id"]
        for message in kept
        if isinstance(message, AIMessage)
        for call in message.tool_calls
    }
    assert all(
        message.tool_call_id in called
        for message in kept
        if isinstance(message, ToolMessage)
    )
    assert any(message.content == "当前要求" for message in kept)


def _oversized_last_batch() -> list[BaseMessage]:
    """构造末批工具结果超长的测试消息列表。"""
    return [
        HumanMessage(content="旧要求" * 500),
        AIMessage(content="旧结论"),
        HumanMessage(content="中段要求"),
        AIMessage(
            content="",
            tool_calls=[tool_call("read", "t1"), tool_call("read", "t2")],
        ),
        ToolMessage(content="结果" * 600, tool_call_id="t1"),
        ToolMessage(content="结果" * 600, tool_call_id="t2"),
    ]


def test_split_falls_back_to_the_last_safe_cut_before_the_final_batch() -> None:
    """验证末批超限时切分回退到其前的最近安全位置。"""
    messages = _oversized_last_batch()
    dropped, kept = split_messages(messages, 1000, None)
    assert dropped == messages[:3]
    assert kept == messages[3:]


async def test_oversized_last_batch_still_folds_the_earlier_turns() -> None:
    """验证末批超限时仍会折叠更早的对话轮次。"""
    messages = _oversized_last_batch()
    model = AsyncMock()
    model.respond.return_value = AIMessage(content="完成")
    updates: list[ContextPayload] = []
    context = _context(model, updates)

    await context.respond(choice=ModelChoice(), messages=messages, tools=[])

    sent = model.respond.await_args.kwargs["messages"]
    assert messages[0] not in sent
    assert messages[3:] == sent[-3:]
    assert context.compression_count == 1


def test_tool_facts_are_available_to_the_compaction_summary() -> None:
    """验证工具消息内容会被保留在压缩摘要输入中。"""
    rows = rows_of(
        [ToolMessage(content="点位 code=T001，温度 26.5", tool_call_id="a")], 0
    )
    assert rows[0].role == "assistant"
    assert "T001" in rows[0].content_json["text"]


def test_matching_assistant_body_does_not_split_a_tool_batch() -> None:
    """验证文本与当前要求相同的助手消息不会拆分工具批次。"""
    call = asks("read", "c1")
    call.content = "当前要求"
    result = ToolMessage(content="T001 温度26.5", tool_call_id="c1")
    current = HumanMessage(content="当前要求")

    dropped, kept = split_messages(
        [
            HumanMessage(content="旧内容" * 3000),
            call,
            result,
            current,
            HumanMessage(content="当前状态"),
        ],
        10,
        "当前要求",
    )

    assert call in dropped
    assert result in dropped
    assert current in kept


def test_estimator_counts_schema_arguments_and_images_without_base64_size() -> (
    None
):
    """验证 token 估算计入工具参数与图片且不按 base64 长度膨胀。"""
    plain = tokens_of([HumanMessage(content="你好")])
    image = HumanMessage(
        content=[
            {
                "type": "image_url",
                "image_url": {"url": "data:image/png;base64," + "A" * 20000},
            }
        ]
    )
    assert tokens_of([image]) > plain
    assert tokens_of([image]) < 5000
    assert tokens_of([], [{"description": "工具" * 200}]) > plain
    assert (
        tokens_of(
            [
                AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "a", "name": "read", "args": {"q": "温度" * 200}}
                    ],
                )
            ]
        )
        > plain
    )


def _overflow() -> ModelRejected:
    """构造上下文长度超限的模型拒绝异常。"""
    cause = BadRequestError(
        "private upstream details",
        response=httpx.Response(
            400, request=httpx.Request("POST", "https://example.test")
        ),
        body={"code": "context_length_exceeded"},
    )
    error = ModelRejected("模型上下文不足")
    error.__cause__ = cause
    return error


async def test_structured_overflow_only_retries_current_request_once() -> None:
    """验证结构化上下文超限错误仅在压缩后重试当前请求一次。"""
    model = AsyncMock()
    model.respond.side_effect = [_overflow(), AIMessage(content="恢复")]
    context = _context(model, [], capacity=100000)
    reply = await context.respond(
        choice=ModelChoice(), messages=_messages(), tools=[]
    )
    assert reply.content == "恢复"
    assert model.respond.await_count == 2
    first, second = model.respond.call_args_list
    assert tokens_of(second.kwargs["messages"]) < tokens_of(
        first.kwargs["messages"]
    )


async def test_recovered_stream_usage_starts_from_the_compressed_input() -> (
    None
):
    """验证超限恢复后的流式用量基于压缩后的输入重新累加。"""
    model = AsyncMock()
    updates: list[ContextPayload] = []

    async def generate(**kwargs: object) -> AIMessage:
        """首次抛出超限并在重试时模拟流式输出。

        Args: kwargs。
        """
        if model.respond.await_count == 1:
            raise _overflow()
        compressed = next(
            update
            for update in reversed(updates)
            if update.state == "compressed"
        )
        sink = kwargs["on_delta"]
        assert callable(sink)
        sink("text", "温" * 150)
        assert updates[-1].used_tokens == compressed.used_tokens + 150
        return AIMessage(content="温" * 150)

    model.respond.side_effect = generate
    context = _context(model, updates, capacity=100000)
    deltas: list[str] = []

    await context.respond(
        choice=ModelChoice(),
        messages=_messages(),
        tools=[],
        on_delta=lambda _channel, text: deltas.append(text),
    )

    assert model.respond.await_count == 2
    assert deltas == ["温" * 150]


async def test_a_second_overflow_and_other_rejections_are_not_looped() -> None:
    """验证二次超限与其他模型拒绝错误不会被无限重试。"""
    for errors, expected in [
        ([_overflow(), _overflow()], 2),
        ([ModelRejected("credentials")], 1),
    ]:
        model = AsyncMock()
        model.respond.side_effect = errors
        context = _context(model, [], capacity=100000)
        with pytest.raises(ModelRejected):
            await context.respond(
                choice=ModelChoice(), messages=_messages(), tools=[]
            )
        assert model.respond.await_count == expected


async def test_failed_summary_leaves_input_and_reports_ready() -> None:
    """验证摘要失败时保留原输入并将状态恢复为就绪。"""
    model = AsyncMock()
    model.respond.return_value = AIMessage(content="继续")
    context = _context(model, [], capacity=9000)
    folder = context.summarizer.fold
    assert isinstance(folder, AsyncMock)
    folder.return_value = None
    original = _messages()
    await context.respond(choice=ModelChoice(), messages=original, tools=[])
    assert model.respond.call_args.kwargs["messages"] == original
    assert context.compression_count == 0


async def test_stream_orders_usage_and_runs_tools_once() -> None:
    """验证流式输出按序上报压缩状态且工具仅执行一次。"""
    model = AsyncMock()
    model.respond.side_effect = [asks("read", "one"), AIMessage(content="完成")]
    queue: asyncio.Queue[ContextEvent | Exception | None] = asyncio.Queue()
    context = _context(model, [])
    context.report = queue.put_nowait
    tool = AsyncMock(return_value="查询结果")
    deps = TurnDeps(
        model=context,
        specs=(
            ToolSpec(
                name="read", description="查询", parameters={}, runs_on="server"
            ),
        ),
        run_tool=tool,
    )
    events = [event async for event in stream_context(deps, _messages(), queue)]
    assert isinstance(events[0], ContextPayload)
    assert events[0].state == "compressing"
    assert isinstance(events[-1], TurnOutcome)
    assert events[-1].reply == "完成"
    assert tool.await_count == 1
    assert len(events[-1].messages) == 3


def test_long_rows_trigger_persisted_summary_before_count_window() -> None:
    """验证超长历史记录会在条数窗口前触发摘要切分。"""
    rows = rows_of(_messages(), 0)
    dropped, kept = summary_partition(rows, 4096)
    assert dropped
    assert kept
    assert kept[0].seq > rows[0].seq


def test_summary_partition_keeps_active_single_tool_turn() -> None:
    """验证单条超大工具回执超过摘要阈值时仍完整保留当前工具调用轮次。"""
    rows = [
        HistoryRow(seq=1, role="user", content_json={"text": "帮我检查大屏"}),
        HistoryRow(
            seq=2,
            role="assistant",
            content_json={
                "text": "",
                "tool_calls": [
                    {
                        "id": "c1",
                        "name": "dashboard.read_canvas",
                        "args": {},
                    }
                ],
            },
        ),
        HistoryRow(
            seq=3,
            role="tool",
            content_json={"tool_call_id": "c1", "text": "中" * 18_500},
        ),
    ]
    dropped, kept = summary_partition(rows, 32_768)
    assert [row.seq for row in dropped] == [1]
    assert [row.seq for row in kept] == [2, 3]


def test_summary_partition_keeps_multi_call_tool_batch() -> None:
    """验证多调用工具批次超限时折叠更早轮次并完整保留尾部工具批次。"""
    earlier = [
        HistoryRow(
            seq=seq,
            role="user" if seq % 2 == 1 else "assistant",
            content_json={"text": f"历史轮次 {seq}"},
        )
        for seq in range(1, 21)
    ]
    batch = [
        HistoryRow(
            seq=21,
            role="assistant",
            content_json={
                "text": "",
                "tool_calls": [
                    {"id": "c1", "name": "dashboard.read_canvas", "args": {}},
                    {"id": "c2", "name": "dashboard.read_canvas", "args": {}},
                    {"id": "c3", "name": "dashboard.read_canvas", "args": {}},
                ],
            },
        ),
        HistoryRow(
            seq=22,
            role="tool",
            content_json={"tool_call_id": "c1", "text": "a" * 19_500},
        ),
        HistoryRow(
            seq=23,
            role="tool",
            content_json={"tool_call_id": "c2", "text": "a" * 19_500},
        ),
        HistoryRow(
            seq=24,
            role="tool",
            content_json={"tool_call_id": "c3", "text": "a" * 19_500},
        ),
    ]
    dropped, kept = summary_partition([*earlier, *batch], 32_768)
    assert [row.seq for row in dropped] == list(range(1, 21))
    assert [row.seq for row in kept] == [21, 22, 23, 24]


def test_summary_partition_never_shrinks_below_min_recent_messages() -> None:
    """验证普通超长对话收缩保留窗口时不会低于最少保留消息条数。"""
    rows = [
        HistoryRow(seq=1, role="user", content_json={"text": "早先问题"}),
        HistoryRow(
            seq=2, role="assistant", content_json={"text": "答" * 19_000}
        ),
        HistoryRow(seq=3, role="user", content_json={"text": "继续分析"}),
    ]
    dropped, kept = summary_partition(rows, 32_768)
    assert [row.seq for row in dropped] == [1]
    assert [row.seq for row in kept] == [2, 3]


async def test_overflow_after_partial_output_does_not_repeat_the_response() -> (
    None
):
    """验证已产生部分输出后发生超限不会重复发起响应。"""
    model = AsyncMock()

    async def partial(**kwargs: object) -> AIMessage:
        """发送部分文本后抛出上下文超限错误。

        Args: kwargs。
        """
        sink = kwargs["on_delta"]
        assert callable(sink)
        sink("text", "已显示的内容")
        raise _overflow()

    model.respond.side_effect = partial
    context = _context(model, [], capacity=100000)
    deltas: list[str] = []
    with pytest.raises(ModelRejected):
        await context.respond(
            choice=ModelChoice(),
            messages=_messages(),
            tools=[],
            on_delta=lambda _channel, text: deltas.append(text),
        )
    assert model.respond.await_count == 1
    assert deltas == ["已显示的内容"]


async def test_no_compressible_history_resets_compressing_state() -> None:
    """验证无历史可压缩时压缩状态会重置为就绪。"""
    model = AsyncMock()
    model.respond.return_value = AIMessage(content="完成")
    updates: list[ContextPayload] = []
    context = _context(model, updates)
    await context.respond(
        choice=ModelChoice(),
        messages=[SystemMessage(content="规则" * 1350)],
        tools=[],
    )
    assert updates[0].state == "compressing"
    assert updates[-1].state == "ready"
    assert context.compression_count == 0


async def test_stream_surfaces_failure_and_cancels_pending_model() -> None:
    """验证流式调用透传异常并在关闭时取消挂起模型任务。"""
    model = AsyncMock()
    model.respond.side_effect = ModelRejected("失败")
    context = _context(model, [])
    queue: asyncio.Queue[ContextEvent | Exception | None] = asyncio.Queue()
    context.report = queue.put_nowait
    deps = TurnDeps(model=context, specs=(), run_tool=AsyncMock())
    with pytest.raises(ModelRejected):
        _ = [item async for item in stream_context(deps, [], queue)]

    started, cancelled = asyncio.Event(), asyncio.Event()

    async def waiting(**_kwargs: object) -> AIMessage:
        """标记启动后等待取消信号。

        Args: _kwargs。
        """
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()
        return AIMessage(content="不应返回")

    model.respond.side_effect = waiting
    queue = asyncio.Queue[ContextEvent | Exception | None]()
    context.report = queue.put_nowait
    stream = stream_context(deps, [], queue)
    await anext(stream)
    await started.wait()
    await stream.aclose()
    await asyncio.wait_for(cancelled.wait(), timeout=1)


def test_multimodal_current_request_is_never_folded() -> None:
    """验证包含多模态内容的当前请求不会被折叠丢弃。"""
    current = HumanMessage(
        content=[
            {"type": "text", "text": "当前要求"},
            {
                "type": "image_url",
                "image_url": {"url": "data:image/png;base64,ABC"},
            },
        ]
    )
    dropped, kept = split_messages(
        [
            HumanMessage(content="旧" * 5000),
            AIMessage(content="旧结论"),
            current,
            HumanMessage(content="状态"),
        ],
        10,
        "当前要求",
    )
    assert current in kept
    assert current not in dropped


async def test_generation_updates_usage_before_the_model_finishes() -> None:
    """验证模型生成期间会实时递增并上报已用 token 数。"""
    model = AsyncMock()
    updates: list[ContextPayload] = []

    async def generate(**kwargs: object) -> AIMessage:
        """流式吐出文本并断言已用 token 递增。

        Args: kwargs。
        """
        sink = kwargs["on_delta"]
        assert callable(sink)
        sink("text", "温度" * 150)
        assert len(updates) > 1
        assert updates[-1].used_tokens > updates[0].used_tokens
        return AIMessage(content="温度" * 150)

    model.respond.side_effect = generate
    context = _context(model, updates)
    await context.respond(
        choice=ModelChoice(),
        messages=[],
        tools=[],
        on_delta=lambda _channel, _text: None,
    )


def test_summary_inputs_are_bounded_even_for_small_model_windows() -> None:
    """验证小模型窗口下摘要输入与旧摘要长度均被有界裁剪。"""
    rows = rows_of(_messages(), 0)
    previous = Summary(
        through_seq=0, text="更早结论" * 2000, model="default:summary"
    )
    bounded, summary = bounded_fold(rows, previous, 1024)
    assert summary is not None
    assert len(summary.text) < len(previous.text)
    assert sum(len(row.content_json["text"]) for row in bounded) < 500
    assert "[中间内容已省略]" in bounded[1].content_json["text"]


def test_long_history_does_not_dilute_the_newly_dropped_rows() -> None:
    """验证较长历史不会稀释新移出窗口的记录内容。"""
    fresh_text = "口径：T001 按小时均值" + "细节" * 100
    rows = [
        HistoryRow(role="user", seq=seq, content_json={"text": fresh_text})
        for seq in range(400)
    ]
    previous = Summary(through_seq=390, text="旧摘要", model="default:summary")

    bounded, _ = bounded_fold(rows, previous, 32768)

    assert [row.seq for row in bounded] == list(range(390, 400))
    assert all(row.content_json["text"] == fresh_text for row in bounded)


def test_a_large_window_keeps_the_previous_summary_in_the_fold_input() -> None:
    """验证大窗口折叠输入中保留上一轮摘要内容。"""
    rows = [
        HistoryRow(role="tool", seq=seq, content_json={"text": "回执" * 3000})
        for seq in range(400)
    ]
    previous = Summary(
        through_seq=390, text="已定口径：T001", model="default:summary"
    )

    bounded, kept = bounded_fold(rows, previous, 128000)
    body = summarize._fold_input(bounded, kept)

    assert "已定口径：T001" in body
    assert len(body) == summarize.MAX_FOLD_CHARS


def test_base_tool_argument_schema_counts_toward_the_context_budget() -> None:
    """验证结构化工具参数模式定义会计入上下文预算。"""

    class SearchArgs(BaseModel):
        """用于测试参数预算统计的查询入参模型。"""

        query: str = Field(description="温度标识与允许范围" * 300)

    def echo(query: str) -> str:
        """原样返回查询文本。

        Args: query。
        """
        return query

    tool = StructuredTool(
        name="search",
        description="查询",
        args_schema=SearchArgs,
        func=echo,
    )
    assert tokens_of([], [tool]) > 2000
