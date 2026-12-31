"""知识库回合编排：保留范围、引用与标题语义，按问题加载固定目录中的标准技能。"""

import json
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field, replace
from typing import Any

from langchain_core.messages import (
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.crud import session_crud
from knowledge_server.apps.chat.errors import ChatUnavailable
from knowledge_server.apps.chat.models import ChatSession
from knowledge_server.apps.chat.services import (
    advance_persist,
    budget,
    client_receipts,
    failed_question,
    title_service,
)
from knowledge_server.apps.chat.services import scope as scope_service
from knowledge_server.apps.chat.services.citations import (
    CitationsFound,
    Cited,
    Ledger,
    as_json,
    with_figures,
)
from knowledge_server.apps.chat.services.context import (
    ContextProjection,
    marked,
)
from knowledge_server.apps.chat.services.markers import numbers_in
from knowledge_server.apps.chat.services.prompt import (
    build_system_prompt,
    scope_messages,
)
from knowledge_server.apps.chat.services.reference_history import (
    model_history,
    model_summary,
)
from knowledge_server.apps.chat.services.scope import BaseScope
from knowledge_server.apps.chat.services.search_receipt import (
    SEARCH_RECEIPTS_MAX_CHARS,
    WIDE_SEARCH_RECEIPTS_MAX_CHARS,
    compact_search_receipts,
)
from knowledge_server.apps.chat.services.tools import (
    ToolDeps,
    build_registry,
)
from knowledge_server.apps.chat.services.tools.execution import ScopedTurn
from knowledge_server.apps.chat.services.tools.guides import (
    describe_tool,
    with_guides,
)
from knowledge_server.apps.chat.skills import default_catalog
from knowledge_server.apps.knowledge.services.assembly import strategies_of
from knowledge_server.container import Container
from knowledge_server.settings import HISTORY_DROP_STEP, MAX_HISTORY_MESSAGES
from knowledge_server.vector_session import paired_session_factory
from lib.auth import CallerContext
from lib.web import closing_iterator
from llmcore import ModelChoice
from llmcore.memory import (
    HistoryRow,
    Summarizer,
    Summary,
    history,
    summarize,
)
from llmcore.output.tool_text import format_tool_output
from llmcore.skills import SkillCatalog, SkillManifest
from llmcore.skills.context import restored_from_messages
from llmcore.skills.tools import METADATA_SPECS
from llmcore.tools.execution import ToolExecutor
from llmcore.tools.registry import ToolRegistry
from llmcore.tools.selection import specs_named
from llmcore.tools.shapes import ToolSpec, openai_schema
from llmcore.turn import (
    DEFAULT_MAX_TOOL_RESULT_CHARS,
    Responder,
    TurnDeps,
    TurnEvent,
    TurnOutcome,
    TurnStep,
    stream_turn,
)

# 创建数据库会话的工厂类型
SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]

# 按当前对话范围与引用账本构造工具注册表的工厂类型
ToolFactory = Callable[[BaseScope, Ledger], ToolRegistry]


@dataclass(frozen=True)
class AdvanceDeps:
    """封装推进单回合对话所需的依赖与预算配置。"""

    sessions: SessionFactory
    model: Responder
    tools: ToolFactory
    summarizer: Summarizer
    # 单次工具产出最大字符数
    tool_result_chars: int = DEFAULT_MAX_TOOL_RESULT_CHARS
    # 历史回放最大字符数，0 表示不限
    history_chars: int = 0
    # 整段上下文总字符预算，0 表示不限
    context_chars: int = 0
    skills: SkillCatalog | None = None
    codes: frozenset[str] | None = None


def deps_of(container: Container, caller: CallerContext) -> AdvanceDeps:
    """从容器装配推进回合所需的依赖，未配置对话档时抛出异常。

    Args: container, caller。
    """
    if not container.answerer.can_answer:
        raise ChatUnavailable("这套部署没有接对话档，知识库对话用不了")
    lanes = strategies_of(container)
    window_tokens = container.settings.model_context_tokens
    afforded = budget.result_chars(window_tokens, DEFAULT_MAX_TOOL_RESULT_CHARS)
    tool_sessions = paired_session_factory(
        container.database,
        container.vector_database,
        milvus_client=container.vector_milvus_client,
    )
    return AdvanceDeps(
        sessions=container.database.session,
        model=container.responder,
        tools=lambda chosen, ledger: build_registry(
            ToolDeps(
                sessions=tool_sessions,
                strategies=lanes,
                scope=chosen,
                ledger=ledger,
                result_chars=afforded,
                refresh=container.catalog.refresh,
            )
        ),
        summarizer=summarize.ModelSummarizer(
            model=container.responder, profile="default"
        ),
        tool_result_chars=afforded,
        history_chars=budget.history_chars(window_tokens, afforded),
        context_chars=budget.context_chars(window_tokens),
        skills=container.skills,
        codes=caller.permissions,
    )


@dataclass(frozen=True)
class ClientToolResult:
    """浏览器跑完反问之后带回来的东西。"""

    call_id: str
    output: Any = None
    error: str | None = None

    def as_text(self) -> str:
        """摊成模型认的一段工具输出。"""
        if self.error is not None:
            return (
                f"失败：{self.error}\ncode: client_tool_failed\n"
                "next_action: 严禁直接结束或返回空答复。"
                "请先按报错修正参数重调，或改用更合适的工具"
                "（若采集点位/历史调用失败、无匹配或无权限，且问题可能涉及"
                "日报/周报/月报/年报统计、设备手册或报警解决方案，"
                "请立即改调 kb.list_bases 与 kb.search 查知识库）；"
                "不要把失败当成空结果。"
            )
        return (
            self.output
            if isinstance(self.output, str)
            else json.dumps(self.output, ensure_ascii=False, default=str)
        )


@dataclass(frozen=True)
class AdvanceInput:
    """推进回合的输入，用户发话与工具回填二选一。"""

    user_text: str | None = None
    tool_results: list[ClientToolResult] = field(
        default_factory=list[ClientToolResult]
    )
    # 前端声明可用的客户端工具名称列表
    client_tools: tuple[str, ...] = ()
    reasoning_effort: str | None = None


MAX_CLIENT_RESULT_CHARS = 8000  # 单条客户端工具回执最大字符数
WIDE_CONTEXT_THRESHOLD_CHARS = 16_000  # 放宽搜索回执预算的上下文阈值


def client_result_chars(deps: AdvanceDeps) -> int:
    """计算本回合单条客户端回执允许的最大字符数。

    Args: deps。
    """
    return min(MAX_CLIENT_RESULT_CHARS, deps.tool_result_chars)


def search_receipt_chars(deps: AdvanceDeps) -> int:
    """计算本回合点位搜索回执共用的字符预算。

    Args: deps。
    """
    if (
        deps.context_chars == 0
        or deps.context_chars >= WIDE_CONTEXT_THRESHOLD_CHARS
    ):
        return WIDE_SEARCH_RECEIPTS_MAX_CHARS
    return SEARCH_RECEIPTS_MAX_CHARS


def incoming_messages(
    payload: AdvanceInput,
    max_chars: int = MAX_CLIENT_RESULT_CHARS,
    search_chars: int = SEARCH_RECEIPTS_MAX_CHARS,
) -> list[BaseMessage]:
    """将本次输入转换为模型可消费的消息列表。

    Args: payload, max_chars, search_chars。
    """
    if payload.user_text is not None:
        return [HumanMessage(content=payload.user_text)]
    texts = compact_search_receipts(
        [result.as_text() for result in payload.tool_results],
        max_chars=search_chars,
    )
    return [
        ToolMessage(
            content=format_tool_output(body, max_chars),
            tool_call_id=result.call_id,
        )
        for result, body in zip(payload.tool_results, texts, strict=True)
    ]


@dataclass(frozen=True)
class LoadedContext:
    """封装从数据库读取的会话历史、摘要、范围与待续角标。"""

    rows: list[HistoryRow]
    summary: Summary | None
    # 当前会话的检索范围
    scope: BaseScope
    # 暂停等待客户端前已发出的角标
    carried: tuple[Cited, ...] = ()


async def load_context(
    session: AsyncSession, *, chat_session_id: uuid.UUID, is_resuming: bool
) -> LoadedContext:
    """读取指定会话的历史消息、摘要、检索范围与待续角标。

    Args: session, chat_session_id, is_resuming。
    """
    rows = await session_crud.messages_of(
        session, chat_session_id, is_context_read=True
    )
    row = await session.get(ChatSession, chat_session_id)
    return LoadedContext(
        rows=model_history(rows, is_resuming=is_resuming),
        summary=model_summary(
            summarize.stored_of(row.summary_json) if row is not None else None
        ),
        scope=await scope_service.resolve(
            session, row.base_scope_ids if row is not None else None
        ),
        carried=(
            await client_receipts.carried_ledger(session, rows)
            if is_resuming
            else ()
        ),
    )


MAX_SKILL_RESTORE_CHARS = 4000  # 技能上下文恢复最大字符数


@dataclass(frozen=True)
class ContextOptions:
    """定义回合上下文组装时的预算与技能选项。"""

    history_chars: int = 0
    skills: tuple[SkillManifest, ...] | None = None
    restore_chars: int = MAX_SKILL_RESTORE_CHARS
    client_result_chars: int = MAX_CLIENT_RESULT_CHARS
    search_receipt_chars: int = SEARCH_RECEIPTS_MAX_CHARS
    should_include_restored: bool = True


def assemble(
    *,
    payload: AdvanceInput,
    rows: list[HistoryRow],
    summary: Summary | None,
    scope: BaseScope,
    options: ContextOptions | None = None,
    fresh: list[BaseMessage] | None = None,
    replayed_all: list[BaseMessage] | None = None,
) -> list[BaseMessage]:
    """按序组装系统规则、范围、摘要、历史、当前输入与技能恢复内容。

    Args: payload, rows, summary, scope, options, fresh, replayed_all。
    """
    options = options or ContextOptions()
    selected = (
        options.skills
        if options.skills is not None
        else default_catalog().select()
    )
    recent = history.window(rows, MAX_HISTORY_MESSAGES, HISTORY_DROP_STEP)
    replayed = history.with_user_requests(
        rows, history.fitted(history.replay(recent), options.history_chars)
    )
    incoming = (
        fresh
        if fresh is not None
        else incoming_messages(
            payload, options.client_result_chars, options.search_receipt_chars
        )
    )
    answered = {
        one.tool_call_id for one in incoming if isinstance(one, ToolMessage)
    }
    orphans = tuple(
        call_id
        for call_id in history.unanswered(replayed)
        if call_id not in answered
    )
    restored = (
        marked(
            restored_from_messages(
                (
                    replayed_all
                    if replayed_all is not None
                    else history.replay(rows)
                ),
                replayed,
                selected,
                options.restore_chars,
            ),
            "restored",
        )
        if options.should_include_restored
        else []
    )
    return [
        *marked(
            [
                SystemMessage(content=build_system_prompt(selected)),
                *scope_messages(scope),
            ],
            "prefix",
        ),
        *marked(summarize.messages_of(model_summary(summary)), "summary"),
        *replayed,
        *history.fillers(orphans),
        *incoming,
        *restored,
    ]


async def advance(
    deps: AdvanceDeps,
    *,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
) -> AsyncIterator[TurnEvent | title_service.SessionTitled | CitationsFound]:
    """推进单回合对话、持久化结果并依次产出引用、标题与回合终态。

    Args: deps, chat_session_id, payload。
    """
    selected = (deps.skills or default_catalog()).select(codes=deps.codes)
    fresh = incoming_messages(
        payload, client_result_chars(deps), search_receipt_chars(deps)
    )
    loaded, messages, replayed_all = await _opened(
        deps, chat_session_id, payload, selected, fresh
    )
    ledger = Ledger()
    if payload.tool_results:
        ledger.seed(loaded.carried)
    registry = deps.tools(loaded.scope, ledger)
    turn = _turn_deps(deps, replayed_all, selected, registry, payload)
    if payload.user_text is not None:
        turn = replace(
            turn,
            model=failed_question.RetainingResponder(
                turn.model, deps.sessions, chat_session_id, payload.user_text
            ),
        )
    produced: list[TurnStep] = []
    outcome: TurnOutcome | None = None
    async with closing_iterator(stream_turn(turn, messages)) as items:
        async for item in items:
            if isinstance(item, TurnOutcome):
                outcome = item
                continue
            if isinstance(item, TurnStep):
                produced.append(item)
            yield item
    if outcome is not None:
        cited = await _stored(
            deps, chat_session_id, fresh, (outcome, produced), ledger
        )
        async with closing_iterator(
            _closing(deps, chat_session_id, payload, cited, outcome)
        ) as tails:
            async for tail in tails:
                yield tail


def _turn_deps(
    deps: AdvanceDeps,
    replayed_all: list[BaseMessage],
    selected: tuple[SkillManifest, ...],
    registry: ToolRegistry,
    payload: AdvanceInput,
) -> TurnDeps:
    """装配单回合执行所需的模型、工具预算与上下文投影配置。

    Args: deps, replayed_all, selected, registry, payload。
    """
    specs = _turn_specs(registry.specs, payload.client_tools)
    scoped = ScopedTurn(registry, deps.model)
    return TurnDeps(
        model=scoped,
        specs=specs,
        run_tool=ToolExecutor(
            specs,
            selected,
            scoped.run,
            describe=describe_tool,
            max_skill_chars=deps.tool_result_chars,
            result_reserve_chars=400 if deps.context_chars > 0 else 0,
        ),
        choice=ModelChoice(effort=payload.reasoning_effort),
        max_context_chars=deps.context_chars,
        max_tool_result_chars=deps.tool_result_chars,
        prepare_messages=ContextProjection(
            deps.context_chars,
            len(
                json.dumps(
                    [openai_schema(one) for one in specs], ensure_ascii=False
                )
            ),
            selected,
            replayed_all,
            _restore_budget(deps),
        ),
    )


async def _stored(
    deps: AdvanceDeps,
    chat_session_id: uuid.UUID,
    fresh: list[BaseMessage],
    made: tuple[TurnOutcome, list[TurnStep]],
    ledger: Ledger,
) -> list[Cited]:
    """解析本回合引用依据并与消息及步骤一并持久化。

    Args: deps, chat_session_id, fresh, made, ledger。
    """
    outcome, produced = made
    cited = await with_figures(
        deps.sessions, ledger.resolve(numbers_in(outcome.reply))
    )
    await advance_persist.persist(
        deps.sessions,
        chat_session_id=chat_session_id,
        record=advance_persist.TurnRecord(
            incoming=fresh,
            outcome=outcome,
            steps=produced,
            citations=as_json(cited),
            ledger=as_json(ledger.issued) if outcome.is_waiting else [],
        ),
    )
    return cited


async def _closing(
    deps: AdvanceDeps,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
    cited: list[Cited],
    outcome: TurnOutcome,
) -> AsyncIterator[TurnEvent | title_service.SessionTitled | CitationsFound]:
    """按顺序产出引用依据、自动标题与回合终态事件。

    Args: deps, chat_session_id, payload, cited, outcome。
    """
    if cited:
        yield CitationsFound(items=tuple(cited))
    named = await _named(deps, chat_session_id, payload, outcome)
    if named is not None:
        yield named
    yield outcome


async def _named(
    deps: AdvanceDeps,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
    outcome: TurnOutcome,
) -> title_service.SessionTitled | None:
    """在会话尚无标题时根据本轮问答自动生成标题。

    Args: deps, chat_session_id, payload, outcome。
    """
    if payload.user_text is None:
        return None
    return await title_service.autotitle(
        deps.sessions,
        deps.model,
        chat_session_id,
        (payload.user_text, "" if outcome.is_waiting else outcome.reply),
    )


def _offered(
    specs: tuple[ToolSpec, ...], client_tools: tuple[str, ...]
) -> tuple[ToolSpec, ...]:
    """筛选本回合对模型可见的服务端工具与已声明客户端工具。

    Args: specs, client_tools。
    """
    wanted = {one.name for one in specs if one.runs_on == "server"}
    wanted.update(
        one.name
        for one in specs
        if one.runs_on == "client" and one.name in client_tools
    )
    return specs_named(specs, frozenset(wanted))


async def _opened(
    deps: AdvanceDeps,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
    selected: tuple[SkillManifest, ...],
    fresh: list[BaseMessage],
) -> tuple[LoadedContext, list[BaseMessage], list[BaseMessage]]:
    """读取会话上下文、更新摘要并组装模型输入消息。

    Args: deps, chat_session_id, payload, selected, fresh。
    """
    async with deps.sessions() as session:
        loaded = await load_context(
            session,
            chat_session_id=chat_session_id,
            is_resuming=bool(payload.tool_results),
        )
    summary = await _summary_of(deps, chat_session_id, loaded)
    replayed_all = history.replay(loaded.rows)
    messages = assemble(
        payload=payload,
        rows=loaded.rows,
        summary=summary,
        scope=loaded.scope,
        options=ContextOptions(
            0 if deps.context_chars > 0 else deps.history_chars,
            selected,
            _restore_budget(deps),
            client_result_chars(deps),
            search_receipt_chars(deps),
            should_include_restored=deps.context_chars <= 0,
        ),
        fresh=fresh,
        replayed_all=replayed_all,
    )
    return loaded, messages, replayed_all


async def _summary_of(
    deps: AdvanceDeps, chat_session_id: uuid.UUID, loaded: LoadedContext
) -> Summary | None:
    """复用或重新生成超出历史窗口的会话摘要。

    Args: deps, chat_session_id, loaded。
    """
    dropped, kept = history.split(
        loaded.rows, MAX_HISTORY_MESSAGES, HISTORY_DROP_STEP
    )
    if not dropped:
        return None
    through = kept[0].seq if kept else dropped[-1].seq + 1
    stamp = summarize.stamp_of(ModelChoice(kind="summary"))
    kept_as_is = summarize.reuse(loaded.summary, through, stamp)
    if kept_as_is is not None:
        return kept_as_is
    folded = await deps.summarizer.fold(dropped, through, loaded.summary)
    if folded is None:
        return loaded.summary
    async with deps.sessions() as session:
        await session.execute(
            update(ChatSession)
            .where(ChatSession.id == chat_session_id)
            .values(summary_json=summarize.as_json(folded))
        )
    return folded


def _turn_specs(
    specs: tuple[ToolSpec, ...], client_tools: tuple[str, ...]
) -> tuple[ToolSpec, ...]:
    """构建附加使用指南后的本回合可见工具声明列表。

    Args: specs, client_tools。
    """
    return tuple(
        with_guides(one)
        for one in (*_offered(specs, client_tools), *METADATA_SPECS)
    )


def _restore_budget(deps: AdvanceDeps) -> int:
    """计算技能恢复内容允许占用的字符预算。

    Args: deps。
    """
    return (
        min(MAX_SKILL_RESTORE_CHARS, deps.context_chars // 8)
        if deps.context_chars > 0
        else MAX_SKILL_RESTORE_CHARS
    )
