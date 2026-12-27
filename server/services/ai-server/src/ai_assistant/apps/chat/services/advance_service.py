"""回合推进服务：组装上下文、执行回合循环并持久化结果。"""

import asyncio
import uuid
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    SystemMessage,
    ToolMessage,
)
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.models import ChatMessage, ChatSession
from ai_assistant.apps.chat.services import (
    advance_persist,
    client_receipts,
    mcp_writes,
)
from ai_assistant.apps.chat.services.client_result import ClientToolResult
from ai_assistant.apps.chat.services.context_stream import (
    ContextEvent,
    context_model,
    stream_context,
)
from ai_assistant.apps.chat.services.context_summary import (
    summary_of as _summary_of,
)
from ai_assistant.apps.chat.services.context_tags import (
    CURRENT_REQUEST_SLOT,
    IMAGE_CALL_ID,
)
from ai_assistant.apps.chat.services.intent import select as tool_select
from ai_assistant.apps.chat.services.intent.client_contract import (
    with_window_defaults,
)
from ai_assistant.apps.chat.services.memory import state_block
from ai_assistant.apps.chat.services.memory.page_context import (
    path_of,
    snapshot_of,
)
from ai_assistant.apps.chat.services.memory.prompt import build_system_prompt
from ai_assistant.apps.chat.services.memory.skill_context import (
    restored_messages,
)
from ai_assistant.apps.chat.services.perception import vision
from ai_assistant.apps.chat.services.planning import plan as plan_service
from ai_assistant.apps.chat.services.tools.execution import ToolExecutor
from ai_assistant.apps.chat.services.tools.mcp_policy import policies_of
from ai_assistant.apps.chat.services.tools.providers.mcp import (
    PROVIDER as MCP_PROVIDER,
)
from ai_assistant.apps.chat.services.tools.registry import (
    ProviderDeps,
    build_registry,
)
from ai_assistant.apps.chat.skills import (
    SkillCatalog,
    SkillManifest,
    default_catalog,
)
from ai_assistant.container import Container
from ai_assistant.llm import (
    DEFAULT_PROFILE,
    GuardedModel,
    ModelChoice,
    ModelDisabled,
    ModelKind,
)
from ai_assistant.settings import MAX_HISTORY_MESSAGES
from lib.errors import ValidationFailed
from lib.logging import get_logger
from lib.web import closing_iterator
from llmcore.memory import (
    HistoryRow,
    Summarizer,
    Summary,
    history,
    summarize,
)
from llmcore.tools.shapes import ToolSpec
from llmcore.turn.loop import (
    ServerToolRunner,
    TurnDeps,
)
from llmcore.turn.types import (
    TurnOutcome,
    TurnStep,
)

_logger = get_logger("assistant.advance")

# 异步数据库会话工厂
SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]

# 按模型档位构造摘要器的工厂
SummarizerFactory = Callable[[str], Summarizer]


@dataclass(frozen=True)
class AdvanceDeps:
    """推进回合所需的依赖与配置。"""

    sessions: SessionFactory
    model: GuardedModel
    server_tools: ServerToolRunner
    summarizer: SummarizerFactory
    # 本轮动态附加的工具规格
    extra_specs: tuple[ToolSpec, ...] = ()
    # 调用者权限码；None 表示不按权限收窄，空集表示全部收窄
    codes: frozenset[str] | None = None
    skills: SkillCatalog | None = None
    context_tokens: int = 32_768
    vision_context_tokens: int = 0


def deps_of(
    container: Container,
    headers: dict[str, str],
    codes: frozenset[str] | None = None,
) -> AdvanceDeps:
    """依据容器与调用者身份构造回合推进依赖。

    Args: container, headers（转发身份头）, codes（调用者权限码）。
    """
    if container.model is None:
        raise ModelDisabled("本部署没有接模型")
    model = container.model
    registry = build_registry(
        ProviderDeps(
            platform=container.platform,
            headers=headers,
            mcp=container.mcp,
            write_allowed=container.settings.mcp_write_names(),
            write_policies=policies_of(container.settings),
            codes=codes,
            sessions=container.database.session,
            embedder=container.embedder,
            knowledge=container.knowledge,
            vector_client=container.vector_client,
        )
    )
    return AdvanceDeps(
        sessions=container.database.session,
        model=model,
        summarizer=_summarizer_factory(model),
        server_tools=registry.run,
        extra_specs=registry.specs_of(MCP_PROVIDER),
        codes=codes,
        skills=container.skills,
        context_tokens=container.settings.model_context_tokens,
        vision_context_tokens=container.settings.vision_context_tokens,
    )


def _summarizer_factory(model: GuardedModel) -> SummarizerFactory:
    """构造按档位生成摘要器的工厂。

    Args: model。
    """

    def make(profile: str) -> Summarizer:
        """按指定模型档位创建摘要器。

        Args: profile。
        """
        return summarize.ModelSummarizer(model=model, profile=profile)

    return make


@dataclass(frozen=True)
class AdvanceInput:
    """回合推进输入；用户发话与工具回填二选一。"""

    surface_kind: str
    surface_label: str = ""
    user_text: str | None = None
    # 本轮随消息附带的图片（data URI）
    user_images: list[str] = field(default_factory=list[str])
    tool_results: list[ClientToolResult] = field(
        default_factory=list[ClientToolResult]
    )
    # 当前工作面摘要
    surface_context: dict[str, Any] | None = None
    # 当前页面声明的客户端工具名；None 表示未上报
    client_tools: list[str] | None = None


def incoming_messages(payload: AdvanceInput) -> list[BaseMessage]:
    """将本轮输入转换为模型消息列表。

    Args: payload。
    """
    if payload.user_text is not None:
        user_message = vision.user_message(
            payload.user_text, payload.user_images
        )
        return [
            user_message.model_copy(
                update={
                    "additional_kwargs": {
                        **user_message.additional_kwargs,
                        CURRENT_REQUEST_SLOT: True,
                    }
                }
            )
        ]
    replies: list[BaseMessage] = [
        ToolMessage(content=result.as_text(), tool_call_id=result.call_id)
        for result in payload.tool_results
    ]
    pictures = [
        vision.image_message(image).model_copy(
            update={"additional_kwargs": {IMAGE_CALL_ID: result.call_id}}
        )
        for result in payload.tool_results
        if (image := result.image())
    ]
    return replies + pictures


def assemble(
    *,
    payload: AdvanceInput,
    rows: Sequence[HistoryRow],
    plan: dict[str, Any] | None,
    summary: Summary | None = None,
    skills: tuple[SkillManifest, ...] | None = None,
) -> list[BaseMessage]:
    """组装本轮模型上下文消息列表。

    Args: payload, rows, plan, summary, skills。
    """
    recent = history.window(rows, MAX_HISTORY_MESSAGES)
    if summary is not None:
        recent = [row for row in recent if row.seq >= summary.through_seq]
    selected = (
        skills
        if skills is not None
        else default_catalog().select(
            payload.surface_kind, path_of(payload.surface_context)
        )
    )
    system = SystemMessage(
        content=build_system_prompt(
            payload.surface_kind,
            skills=selected,
        )
    )
    messages = _adjacent_replies(
        [
            *history.with_user_requests(rows, history.replay(recent)),
            *incoming_messages(payload),
        ]
    )
    return [
        system,
        *summarize.messages_of(summary),
        *messages,
        *restored_messages(rows, recent, selected),
        *state_block.messages_of(
            snapshot_of(payload.surface_context, payload.surface_label), plan
        ),
    ]


def _adjacent_replies(messages: Sequence[BaseMessage]) -> list[BaseMessage]:
    """将工具回执紧邻对应调用排列。

    Args: messages。
    """
    replies: dict[str, ToolMessage] = {}
    for message in messages:
        if isinstance(message, ToolMessage):
            replies[message.tool_call_id] = message
    ordered: list[BaseMessage] = []
    seen: set[str] = set()
    for message in messages:
        if isinstance(message, ToolMessage):
            continue
        ordered.append(message)
        if not isinstance(message, AIMessage):
            continue
        for call in message.tool_calls:
            call_id = str(call.get("id") or "")
            if not call_id or call_id in seen:
                raise ValidationFailed(
                    "历史工具调用 id 缺失或不唯一，无法安全重放回执"
                )
            seen.add(call_id)
            ordered.append(
                replies.get(call_id)
                or ToolMessage(
                    content="这一步尚无实际回执，执行状态未知；不要自动重试。",
                    tool_call_id=call_id,
                )
            )
    return ordered


@dataclass(frozen=True)
class LoadedContext:
    """从存储读取的回合初始上下文。"""

    rows: list[HistoryRow]
    plan: dict[str, Any] | None
    summary: Summary | None
    choice: ModelChoice


async def load_context(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
    messages: Sequence[ChatMessage] | None = None,
) -> LoadedContext:
    """读取会话历史、计划、已有摘要与模型选择。

    Args: session, chat_session_id, payload, messages。
    """
    rows = (
        messages
        if messages is not None
        else await session_crud.messages_of(session, chat_session_id)
    )
    row = await session.get(ChatSession, chat_session_id)
    return LoadedContext(
        rows=[_history_row(one) for one in rows],
        plan=row.plan_json if row is not None else None,
        summary=(
            summarize.stored_of(row.summary_json) if row is not None else None
        ),
        choice=_choice_of(row, payload),
    )


def _history_row(row: ChatMessage) -> HistoryRow:
    """将消息记录转换为领域历史行。

    Args: row。
    """
    return HistoryRow(role=row.role, seq=row.seq, content_json=row.content_json)


# 单次推进输出的事件类型
AdvanceEvent = ContextEvent | plan_service.PlanUpdate


async def advance(
    deps: AdvanceDeps,
    *,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
) -> AsyncIterator[AdvanceEvent]:
    """推进回合、流式产出事件并持久化结果。

    Args: deps, chat_session_id, payload。
    """
    selected = (deps.skills or default_catalog()).select(
        payload.surface_kind, path_of(payload.surface_context), deps.codes
    )
    opened = await _opened(deps, chat_session_id, payload, selected)
    turn, updates, plans = _new_turn(
        deps, payload, chat_session_id, selected, opened
    )
    messages = opened[0]
    produced: list[TurnStep] = []
    outcome: TurnOutcome | None = None
    async with closing_iterator(
        stream_context(turn, messages, updates)
    ) as items:
        async for item in items:
            if isinstance(item, TurnOutcome):
                outcome = with_window_defaults(item, payload.client_tools)
                continue
            if isinstance(item, TurnStep):
                produced.append(item)
            yield item
            if _wrote_plan(item) and plans.latest is not None:
                yield plan_service.PlanUpdate(plan=plans.latest)
    if outcome is not None:
        await _persist_turn(deps, chat_session_id, payload, outcome, produced)
        yield outcome


def _new_turn(
    deps: AdvanceDeps,
    payload: AdvanceInput,
    chat_session_id: uuid.UUID,
    selected: tuple[SkillManifest, ...],
    opened: tuple[list[BaseMessage], ModelChoice, str | None],
) -> tuple[
    TurnDeps,
    asyncio.Queue[ContextEvent | Exception | None],
    plan_service.PlanTools,
]:
    """构造本次回合的运行依赖、事件队列与计划工具。

    Args: deps, payload, chat_session_id, selected, opened。
    """
    _, choice, request = opened
    plans = plan_service.PlanTools(
        sessions=deps.sessions, chat_session_id=chat_session_id
    )
    specs = tool_select.specs_for(
        payload.surface_kind,
        payload.client_tools,
        codes=deps.codes,
        extra=deps.extra_specs,
        skills=selected,
    )
    updates: asyncio.Queue[ContextEvent | Exception | None] = asyncio.Queue()
    model = context_model(deps, choice, updates.put_nowait, request)
    model.skills = selected
    snapshot = snapshot_of(payload.surface_context, payload.surface_label)

    async def persist_partial(result: TurnOutcome) -> None:
        """持久化回合的阶段性结果。

        Args: result。
        """
        await _persist_turn(
            deps, chat_session_id, payload, result, result.steps
        )

    turn = TurnDeps(
        model=model,
        specs=specs,
        run_tool=ToolExecutor(
            specs,
            selected,
            _with_plan_tools(plans, deps.server_tools),
            result_reserve_chars=256,
        ),
        choice=choice,
        prepare_messages=lambda given: state_block.current_view(
            given, snapshot, plans
        ),
        remaining_tool_chars=model.remaining_tool_chars,
        persist_partial=persist_partial,
    )
    return turn, updates, plans


async def _persist_turn(
    deps: AdvanceDeps,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
    outcome: TurnOutcome,
    produced: list[TurnStep],
) -> None:
    """持久化本回合新增输入与产出。

    Args: deps, chat_session_id, payload, outcome, produced。
    """
    await advance_persist.persist(
        deps.sessions,
        chat_session_id=chat_session_id,
        incoming=(
            incoming_messages(payload) if payload.user_text is not None else []
        ),
        outcome=outcome,
        steps=produced,
    )


async def _opened(
    deps: AdvanceDeps,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
    selected: tuple[SkillManifest, ...],
) -> tuple[list[BaseMessage], ModelChoice, str | None]:
    """加载会话上下文、更新摘要并组装初始消息。

    Args: deps, chat_session_id, payload, selected。
    """
    async with deps.sessions() as session:
        if payload.user_text is not None:
            await mcp_writes.invalidate_pending(session, chat_session_id)
        loaded_messages: list[ChatMessage] | None = None
        if payload.tool_results:
            _, loaded_messages = await client_receipts.record_with_messages(
                session, chat_session_id, payload.tool_results
            )
        loaded = (
            await load_context(
                session,
                chat_session_id=chat_session_id,
                payload=payload,
                messages=loaded_messages,
            )
            if loaded_messages is not None
            else await load_context(
                session, chat_session_id=chat_session_id, payload=payload
            )
        )
    summary = await _summary_of(deps, chat_session_id, loaded)
    messages = assemble(
        payload=payload,
        rows=loaded.rows,
        plan=loaded.plan,
        summary=summary,
        skills=selected,
    )
    request = _pinned_request_text(payload, loaded.rows)
    return messages, loaded.choice, request


def _pinned_request_text(
    payload: AdvanceInput, rows: Sequence[HistoryRow]
) -> str | None:
    """提取本轮需保留的用户文本请求。

    Args: payload, rows。
    """
    if payload.user_text is not None:
        return payload.user_text if payload.user_text.strip() else None
    latest_user = next(
        (row for row in reversed(rows) if row.role == "user"), None
    )
    if latest_user is None:
        return None
    raw = latest_user.content_json.get("text")
    if not isinstance(raw, str):
        return None
    return raw if raw.replace(vision.PLACEHOLDER, "").strip() else None


def _choice_of(row: ChatSession | None, payload: AdvanceInput) -> ModelChoice:
    """确定本轮使用的模型类别、档位与推理强度。

    Args: row, payload。
    """
    kind: ModelKind = "vision" if has_image(payload) else "chat"
    if row is None:
        return ModelChoice(kind=kind)
    return ModelChoice(
        kind=kind,
        profile=row.model_profile or DEFAULT_PROFILE,
        effort=row.reasoning_effort,
    )


def _wrote_plan(item: AdvanceEvent) -> bool:
    """判断事件是否为成功的计划写入步骤。

    Args: item。
    """
    return (
        isinstance(item, TurnStep)
        and plan_service.is_plan_tool(item.name)
        and item.state == "succeeded"
    )


def _with_plan_tools(
    plans: plan_service.PlanTools, base: ServerToolRunner
) -> ServerToolRunner:
    """组合计划工具与其余服务端工具的执行入口。

    Args: plans, base。
    """

    async def run(name: str, arguments: dict[str, Any]) -> Any:
        """分派执行计划工具或其他服务端工具。

        Args: name, arguments。
        """
        if plan_service.is_plan_tool(name):
            return await plans.run(name, arguments)
        return await base(name, arguments)

    return run


def has_image(payload: AdvanceInput) -> bool:
    """判断本轮输入是否包含图片。

    Args: payload。
    """
    if payload.user_images:
        return True
    return any(one.image() is not None for one in payload.tool_results)
