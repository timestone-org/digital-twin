"""提供回合编排入口，协调模型调用、服务端工具与客户端待办。见 docs/adr/0037。"""

import asyncio
import operator
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import suppress
from dataclasses import dataclass, field, replace
from typing import Annotated, Any, TypedDict
from uuid import uuid4

from langchain_core.messages import AIMessage, BaseMessage, ToolMessage
from langchain_core.messages.tool import ToolCall
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages

from lib.logging import get_logger
from llmcore import (
    DeltaChannel,
    DeltaSink,
    ModelChoice,
)
from llmcore.deltas import REASONING_KEY, reasoning_of, text_of
from llmcore.output.tool_text import format_tool_output
from llmcore.textcalls import salvage
from llmcore.tools.names import restore_offered_aliases
from llmcore.tools.ports import BudgetedToolRunner, ServerToolRunner
from llmcore.tools.shapes import (
    ToolSpec,
    openai_schema,
)
from llmcore.turn import budget as tool_limits
from llmcore.turn.budget import RemainingBudget, ToolBudget
from llmcore.turn.ceiling import step_ceiling
from llmcore.turn.exclusive import isolate_exclusive_call
from llmcore.turn.ports import Responder
from llmcore.turn.progress import PersistPartial, TurnProgress
from llmcore.turn.types import (
    ClientToolCall,
    TurnDelta,
    TurnOutcome,
    TurnStep,
)

DEFAULT_MAX_STEPS = 24  # 单回合默认最大步数
DEFAULT_MAX_TOOL_RESULT_CHARS = 20_000  # 单个工具结果默认字符上限
# 工具结果最小预留字符数
MIN_TOOL_RESULT_CHARS = tool_limits.MIN_TOOL_RESULT_CHARS

_logger = get_logger("chat.turn")

_THINK = "think"  # 模型推理节点名称
_USE_TOOLS = "use_tools"  # 工具执行节点名称

_STOP = object()  # 回合事件流结束哨兵

TurnEvent = TurnDelta | TurnStep | TurnOutcome


class TurnState(TypedDict):
    """描述回合执行状态。"""

    messages: Annotated[Sequence[BaseMessage], add_messages]
    steps: Annotated[list[TurnStep], operator.add]
    pending: tuple[ClientToolCall, ...]


class TurnUpdate(TypedDict, total=False):
    """描述回合节点的局部状态更新。"""

    messages: Sequence[BaseMessage]
    steps: list[TurnStep]
    pending: tuple[ClientToolCall, ...]


@dataclass(frozen=True)
class TurnDeps:
    """封装执行单个回合所需的依赖与配置。"""

    model: Responder
    specs: tuple[ToolSpec, ...]
    run_tool: ServerToolRunner
    # 本轮使用的模型选择
    choice: ModelChoice = field(default_factory=ModelChoice)
    # 模型增量输出回调
    on_delta: DeltaSink | None = None
    # 单回合最大执行步数
    max_steps: int = DEFAULT_MAX_STEPS
    # 上下文字符预算，0 表示不限制
    max_context_chars: int = 0
    # 单个工具结果字符上限
    max_tool_result_chars: int = DEFAULT_MAX_TOOL_RESULT_CHARS
    # 发送给模型前的消息投影函数
    prepare_messages: (
        Callable[[Sequence[BaseMessage]], list[BaseMessage]] | None
    ) = None
    remaining_tool_chars: RemainingBudget | None = None
    persist_partial: PersistPartial | None = None

    def tool_budget(self, schemas: list[dict[str, Any]]) -> ToolBudget:
        """根据当前工具声明构建回合工具预算。

        Args: schemas。
        """
        return ToolBudget(
            schemas,
            self.max_context_chars,
            self.max_tool_result_chars,
            self.remaining_tool_chars,
        )


async def run_turn(deps: TurnDeps, messages: list[BaseMessage]) -> TurnOutcome:
    """执行单个回合并返回最终结果。

    Args: deps, messages。
    """
    progress = TurnProgress(len(messages), deps.persist_partial)
    graph = _build_graph(deps, progress)
    seed: TurnState = {"messages": messages, "steps": [], "pending": ()}
    async with progress.preserve():
        with step_ceiling():
            final = await graph.ainvoke(
                seed, {"recursion_limit": deps.max_steps}
            )
    return _outcome(final, len(messages))


async def stream_turn(
    deps: TurnDeps, messages: list[BaseMessage]
) -> AsyncIterator[TurnEvent]:
    """流式执行单个回合，依次产出增量、步骤与最终结果。

    Args: deps, messages。
    """
    queue: asyncio.Queue[TurnEvent | object] = asyncio.Queue()
    worker = asyncio.create_task(
        _pump(replace(deps, on_delta=_pusher(queue)), messages, queue)
    )
    try:
        while True:
            item = await queue.get()
            if item is _STOP:
                break
            if isinstance(item, BaseException):
                raise item
            yield _as_event(item)
    finally:
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker


def _pusher(queue: asyncio.Queue[TurnEvent | object]) -> DeltaSink:
    """创建将模型增量写入事件队列的回调。

    Args: queue。
    """

    def push(channel: DeltaChannel, text: str) -> None:
        """将单个模型增量放入事件队列。

        Args: channel, text。
        """
        queue.put_nowait(TurnDelta(channel=channel, text=text))

    return push


async def _pump(
    deps: TurnDeps,
    messages: list[BaseMessage],
    queue: asyncio.Queue[TurnEvent | object],
) -> None:
    """将回合执行事件与异常转发至队列并发送结束标记。

    Args: deps, messages, queue。
    """
    try:
        async for item in _walk(deps, messages):
            queue.put_nowait(item)
    except Exception as error:
        queue.put_nowait(error)
    finally:
        queue.put_nowait(_STOP)


async def _walk(
    deps: TurnDeps, messages: list[BaseMessage]
) -> AsyncIterator[TurnStep | TurnOutcome]:
    """运行回合流程，逐步产出新增步骤与最终结果。

    Args: deps, messages。
    """
    progress = TurnProgress(len(messages), deps.persist_partial)
    graph = _build_graph(deps, progress)
    seed: TurnState = {"messages": messages, "steps": [], "pending": ()}
    seen = 0
    latest: dict[str, Any] = {}
    async with progress.preserve():
        with step_ceiling():
            async for state in graph.astream(  # type: ignore[reportUnknownMemberType]  # 理由：langgraph 类型标注不完整
                seed, {"recursion_limit": deps.max_steps}, stream_mode="values"
            ):
                latest = dict(state)
                steps = list(latest.get("steps") or [])
                for step in steps[seen:]:
                    yield step
                seen = len(steps)
    yield _outcome(latest, len(messages))


def _as_event(item: TurnEvent | object) -> TurnEvent:
    """校验并收窄队列产出的回合事件对象。

    Args: item。
    """
    if isinstance(item, TurnDelta | TurnStep | TurnOutcome):
        return item
    raise TypeError(f"回合里冒出了一个不认识的东西：{type(item).__name__}")


def _build_graph(deps: TurnDeps, progress: TurnProgress) -> Any:
    """构建回合编排状态图。

    Args: deps, progress。
    """
    graph = StateGraph(TurnState)
    graph.add_node(_THINK, _thinker(deps))  # type: ignore[reportUnknownMemberType]  # 理由：langgraph 类型标注不完整
    graph.add_node(_USE_TOOLS, _tool_step(deps, progress))  # type: ignore[reportUnknownMemberType]  # 理由：langgraph 类型标注不完整
    graph.add_edge(START, _THINK)
    graph.add_conditional_edges(  # type: ignore[reportUnknownMemberType]  # 理由：langgraph 类型标注不完整
        _THINK, _after_think, {_USE_TOOLS: _USE_TOOLS, END: END}
    )
    graph.add_conditional_edges(  # type: ignore[reportUnknownMemberType]  # 理由：langgraph 类型标注不完整
        _USE_TOOLS, _after_tools, {_THINK: _THINK, END: END}
    )
    return graph.compile()  # type: ignore[reportUnknownMemberType]  # 理由：langgraph 类型标注不完整


def _thinker(deps: TurnDeps) -> Callable[[TurnState], Awaitable[TurnUpdate]]:
    """构造执行单次模型调用的节点函数。

    Args: deps。
    """
    client_names = frozenset(
        spec.name for spec in deps.specs if spec.runs_on == "client"
    )
    schemas = [openai_schema(spec) for spec in deps.specs]
    budget = deps.tool_budget(schemas)
    offered = frozenset(spec.name for spec in deps.specs)
    exclusive_names = frozenset(
        spec.name for spec in deps.specs if spec.is_exclusive
    )

    async def think(state: TurnState) -> TurnUpdate:
        """调用模型并生成状态更新与客户端待办。

        Args: state。
        """
        messages = _prepared(deps, state["messages"])
        roomy = budget.can_offer(messages)
        answered = await deps.model.respond(
            choice=deps.choice,
            messages=messages,
            tools=schemas if roomy else [],
            on_delta=deps.on_delta,
        )
        offered_now: frozenset[str] = offered if roomy else frozenset()
        reply = isolate_exclusive_call(
            restore_offered_aliases(
                _salvaged(answered, offered_now), offered_now
            ),
            exclusive_names,
        )
        if reply.tool_calls:
            budget.check_batch([*messages, reply], len(reply.tool_calls))
        pending = _client_calls(reply, client_names)
        return {
            "messages": [reply],
            "steps": [_model_step(reply)],
            "pending": pending,
        }

    return think


def _salvaged(reply: AIMessage, offered: frozenset[str]) -> AIMessage:
    """在缺少原生工具调用时从模型正文或思考通道中恢复工具调用。

    Args: reply, offered。
    """
    if reply.tool_calls:
        return reply
    body = text_of(reply)
    made = salvage(body, offered)
    source = "text"
    if not made.calls and not body.strip():
        made = salvage(reasoning_of(reply), offered)
        source = "reasoning"
    if not made.calls:
        return reply
    _logger.warning(
        "tool_call_salvaged",
        "模型把工具调用写进了文本通道，已捡回",
        source=source,
        tools=",".join(one.name for one in made.calls),
    )
    batch_id = uuid4().hex
    kwargs = dict(reply.additional_kwargs)
    if source == "reasoning" and isinstance(kwargs.get(REASONING_KEY), str):
        kwargs[REASONING_KEY] = made.text
    return AIMessage(
        content=made.text if source == "text" else "",
        tool_calls=[
            ToolCall(
                id=f"salvaged-{batch_id}-{at}",
                name=one.name,
                args=one.arguments,
            )
            for at, one in enumerate(made.calls, start=1)
        ],
        additional_kwargs=kwargs,
        response_metadata=reply.response_metadata,
        usage_metadata=reply.usage_metadata,
    )


def _tool_step(
    deps: TurnDeps,
    progress: TurnProgress,
) -> Callable[[TurnState], Awaitable[TurnUpdate]]:
    """构造执行服务端工具批次的节点函数。

    Args: deps, progress。
    """
    client_names = frozenset(
        spec.name for spec in deps.specs if spec.runs_on == "client"
    )
    budget = deps.tool_budget([openai_schema(spec) for spec in deps.specs])

    async def use_tools(state: TurnState) -> TurnUpdate:
        """顺序执行本批服务端工具并返回状态更新。

        Args: state。
        """
        asked = _tool_calls(state["messages"])
        outputs: list[BaseMessage] = []
        steps: list[TurnStep] = []
        server_calls = [call for call in asked if call.name not in client_names]
        for index, call in enumerate(server_calls):
            messages = _prepared(deps, [*state["messages"], *outputs])
            message, step = await _run_one(
                deps.run_tool,
                call,
                budget.share(messages, len(asked) - index),
            )
            outputs.append(message)
            steps.append(step)
            progress.completed(
                state["messages"], state["steps"], outputs, steps
            )
        return {"messages": outputs, "steps": steps}

    return use_tools


async def _run_one(
    run_tool: ServerToolRunner, call: ClientToolCall, max_chars: int
) -> tuple[ToolMessage, TurnStep]:
    """执行单个服务端工具并返回对应的消息与步骤记录。

    Args: run_tool, call, max_chars。
    """
    try:
        result = (
            await run_tool.run_with_budget(call.name, call.arguments, max_chars)
            if isinstance(run_tool, BudgetedToolRunner)
            else await run_tool(call.name, call.arguments)
        )
    except Exception as error:
        reason = f"{type(error).__name__}: {error}"
        if len(reason) + len("失败：") > max_chars:
            reason = "工具失败，执行结果未知；写操作请先读回核验。"[
                : max(0, max_chars - len("失败："))
            ]
        _logger.warning("server_tool_failed", "服务端工具失败", tool=call.name)
        return (
            ToolMessage(content=f"失败：{reason}", tool_call_id=call.call_id),
            TurnStep(
                kind="server_tool",
                name=call.name,
                state="failed",
                title=f"{call.name} 没跑成",
                input_json=call.arguments,
                error=reason,
            ),
        )
    body = format_tool_output(result, max_chars)
    return (
        ToolMessage(content=body, tool_call_id=call.call_id),
        TurnStep(
            kind="server_tool",
            name=call.name,
            state="succeeded",
            title=f"{call.name} 跑完了",
            input_json=call.arguments,
            output_json={"body": body},
        ),
    )


def _prepared(
    deps: TurnDeps, messages: Sequence[BaseMessage]
) -> list[BaseMessage]:
    """返回经可选投影处理后的模型输入消息列表。

    Args: deps, messages。
    """
    return (
        deps.prepare_messages(messages)
        if deps.prepare_messages
        else list(messages)
    )


def _after_think(state: TurnState) -> str:
    """根据是否存在服务端工具调用决定下一节点。

    Args: state。
    """
    asked = _tool_calls(state["messages"])
    pending_names = {call.name for call in state["pending"]}
    has_server = any(call.name not in pending_names for call in asked)
    return _USE_TOOLS if has_server else END


def _after_tools(state: TurnState) -> str:
    """根据是否仍有客户端待办决定继续推理或结束回合。

    Args: state。
    """
    return END if state["pending"] else _THINK


def _tool_calls(messages: Sequence[BaseMessage]) -> list[ClientToolCall]:
    """提取最后一条助手消息中的工具调用列表。

    Args: messages。
    """
    for message in reversed(messages):
        if isinstance(message, AIMessage):
            return [
                ClientToolCall(
                    call_id=str(call.get("id") or ""),
                    name=str(call.get("name") or ""),
                    arguments=dict(call.get("args") or {}),
                )
                for call in message.tool_calls
            ]
    return []


def _client_calls(
    reply: AIMessage, client_names: frozenset[str]
) -> tuple[ClientToolCall, ...]:
    """筛选模型回复中需由客户端执行的工具调用。

    Args: reply, client_names。
    """
    return tuple(
        call for call in _tool_calls([reply]) if call.name in client_names
    )


def _model_step(reply: AIMessage) -> TurnStep:
    """将一次模型回复记录为回合步骤。

    Args: reply。
    """
    count = len(reply.tool_calls)
    title = f"决定调用 {count} 个工具" if count else "给出答复"
    return TurnStep(kind="model", name="model", state="succeeded", title=title)


def _outcome(final: dict[str, Any], seeded: int) -> TurnOutcome:
    """将回合最终状态汇总为回合结果。

    Args: final, seeded。
    """
    messages = list(final.get("messages") or [])
    pending = tuple(final.get("pending") or ())
    made = TurnOutcome(
        messages=messages[seeded:],
        steps=list(final.get("steps") or []),
        pending=pending,
        reply=_last_text(messages),
    )
    if not made.reply and not made.is_waiting:
        _logger.warning(
            "turn_said_nothing",
            "回合结束了，模型一个字都没说",
            steps=len(made.steps),
        )
    return made


def _last_text(messages: Sequence[BaseMessage]) -> str:
    """提取最后一条助手消息的正文文本。

    Args: messages。
    """
    for message in reversed(messages):
        if isinstance(message, AIMessage):
            return text_of(message)
    return ""
