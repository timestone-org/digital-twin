"""推进一个回合：装上下文、跑循环、逐步吐出去、落库。

⚠ **不用请求级的数据库会话。** 流式响应的生成器跑在路由函数返回之后，那时
请求作用域的依赖可能已经收摊了——拿着一个关掉的会话去写库，报出来的错与
「助手做了什么」毫无关系，且只在流够长时才出现。本模块自己从容器开会话。

⚠ 落库在**流结束之前**完成。停在等浏览器时尤其要紧：浏览器一定会带着结果
回来，而它要能在库里找到自己接的是哪一步。
"""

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

# 开一个数据库会话。⚠ 留成可注入的：流式响应的生成器跑在路由函数返回之后，
# 拿请求作用域那个会话会碰上一个已经收摊的依赖；而用例要把它换成自己那条
# 回滚连接，否则跑一遍回合就在库里留下真数据
SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]

# 按会话的档位造一个折叠器。⚠ 是工厂不是单例：折叠要跟着这个会话选的那一路走，
# 否则一个只登录了订阅账号的部署永远折不出摘要（`memory/summarize.py`）
SummarizerFactory = Callable[[str], Summarizer]


@dataclass(frozen=True)
class AdvanceDeps:
    """推进一个回合要的那几样。"""

    sessions: SessionFactory
    model: GuardedModel
    server_tools: ServerToolRunner
    summarizer: SummarizerFactory
    # 这一轮才知道的那几个工具规格（眼下只有 MCP：某一路连不上时它的工具这一轮
    # 就不在）。⚠ 它们不在静态的 `TOOL_SPECS` 里，要单独交给 `specs_for`
    extra_specs: tuple[ToolSpec, ...] = ()
    # 调用者持有的权限码，`PermissionGate` 按它收窄技能。
    # ⚠ 只能来自已认证的 `CallerContext`，绝不从载荷取——载荷是用户可控的。
    # ⚠ `None` 与空集不是一回事：`None` 是「没给」这一道不收窄，空集是「一个码
    # 都没有」该收窄的一个不留（`intent/ports.py` 的 `TurnContext.codes`）
    codes: frozenset[str] | None = None
    skills: SkillCatalog | None = None
    context_tokens: int = 32_768
    vision_context_tokens: int = 0


def deps_of(
    container: Container,
    headers: dict[str, str],
    codes: frozenset[str] | None = None,
) -> AdvanceDeps:
    """从容器取出这几样；没接模型就抛。

    ⚠ `headers` 是这一次调用要转发给 platform 的身份头，**每请求一份**。
    做成进程级的话，两个用户的请求会互相借用对方的身份。

    Args: container, headers, codes（调用者的权限码；只许由路由从已认证的
        `CallerContext` 传进来）。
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
            # ⚠ 这两样不接上，长期记忆那两个工具就只能回一句「还没接上仓储」
            # ——而模型看得见它们，于是每次都会先调一次再改口
            sessions=container.database.session,
            embedder=container.embedder,
            knowledge=container.knowledge,
            skills=container.skills,
        )
    )
    return AdvanceDeps(
        sessions=container.database.session,
        model=model,
        summarizer=_summarizer_factory(model),
        # ⚠ 走注册表而不是直接造 `ServerTools`：客户端那一路的名字也在表里，
        # 于是「本该交给浏览器的工具走到了服务端」会得到一句说得清的错
        # （`RunsElsewhere`），而不是与「模型编了个工具名」混成同一档
        server_tools=registry.run,
        # ⚠ 与 `registry.run` 取自**同一份**注册表：各造一份的话，下发的清单
        # 与真能跑的那一份会漂开，而两边都不报错
        extra_specs=registry.specs_of(MCP_PROVIDER),
        codes=codes,
        skills=container.skills,
        context_tokens=container.settings.model_context_tokens,
        vision_context_tokens=container.settings.vision_context_tokens,
    )


def _summarizer_factory(model: GuardedModel) -> SummarizerFactory:
    """按档位造折叠器的那个口子。

    Args: model（带断路器的模型调用面）。
    """

    def make(profile: str) -> Summarizer:
        return summarize.ModelSummarizer(model=model, profile=profile)

    return make


@dataclass(frozen=True)
class AdvanceInput:
    """推进一次要的输入。用户发话与工具回填**二选一**。"""

    surface_kind: str
    surface_label: str = ""
    user_text: str | None = None
    # 用户随这句话贴的图（完整 data URI）。⚠ 与截图同口径：只活这一轮，
    # 落库存一句占位——存下来的话这个会话每重放一次就再喂一遍
    user_images: list[str] = field(default_factory=list[str])
    tool_results: list[ClientToolResult] = field(
        default_factory=list[ClientToolResult]
    )
    # 这一屏此刻的摘要。⚠ **每一次推进都带最新的一份**，不只在用户发话那次：
    # 提示词每一轮现拼，只在第一轮带的话，助手动了两下之后看到的就是一屏
    # 它自己都不知道改成什么样了的画布
    surface_context: dict[str, Any] | None = None
    # 这一页实现了哪些客户端工具（前端自报）。None = 老前端，退回技能声明推导
    client_tools: list[str] | None = None


def incoming_messages(payload: AdvanceInput) -> list[BaseMessage]:
    """把这一次的输入摊成模型认的消息。

    ⚠ 工具回填必须逐条带回 `call_id`：对不上的话，模型看到的是「我问了 A，
    回来的是 B 的答案」，而它多半会顺着错的往下走。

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
    # ⚠ 图统一排在这一批工具消息**之后**：夹在中间的话，工具消息与它对应的
    # 调用就不再相邻，而有的端点按相邻性校验这一段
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
    """按稳定性组装上下文，回执邻接与恢复规则见 AI_ASSISTANT_SKILLS。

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
    """模型视图按调用归属放回执，保留其它消息与截图顺序。

    Args: messages。
    """
    replies: dict[str, ToolMessage] = {}
    for message in messages:
        if isinstance(message, ToolMessage):
            # ⚠ 后写覆盖先写：本轮带入的截图回执（HANDOFF）排在落库重放的
            # 占位（PLACEHOLDER）之后，避免覆盖掉本轮交接提示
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
    """一次读库拿到的原料。折叠与拼装都在事务之外用它。"""

    rows: list[HistoryRow]
    plan: dict[str, Any] | None
    summary: Summary | None
    choice: ModelChoice


async def load_context(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
) -> LoadedContext:
    """读出这个会话的历史、计划、已有摘要与模型选择。

    ⚠ 只读不拼：拼装要等折叠的结果，而折叠是一次模型调用，不能在这个事务里跑
    （database-standard：事务里禁止外部 IO）。

    Args: session, chat_session_id, payload。
    """
    rows = await session_crud.messages_of(session, chat_session_id)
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
    """库里的一行 → 上下文那一层认的一条。

    ⚠ 这一步是**边界**：`llmcore` 不许含 ORM（ADR-0037 决策二），所以从这里往下
    全是领域类型。映一次的代价换来的是那一层能被两个服务共用。

    Args: row。
    """
    return HistoryRow(role=row.role, seq=row.seq, content_json=row.content_json)


# 一次推进往外吐的东西：回合事件，外加计划快照
AdvanceEvent = ContextEvent | plan_service.PlanUpdate


async def advance(
    deps: AdvanceDeps,
    *,
    chat_session_id: uuid.UUID,
    payload: AdvanceInput,
) -> AsyncIterator[AdvanceEvent]:
    """推进并持久化回合，增量只展示，实际输入与结果落库。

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
            # 计划刚写完的那一步后面紧跟一帧快照：前端的清单与步骤同步长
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
    """按本次调用的模型、工具与状态建立回合。"""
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
    """工具回执已经在模型调用前落库；这里只落本回合新输入与产出。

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
    """读原料 → 折叠 → 拼上下文。

    ⚠ 原料一次会话里读完：分两次开的话，中途改过模型的那一轮会读到两份不一致
    的状态（提示词按旧的拼、模型按新的取）。

    ⚠ 折叠**在事务之外**：那是一次模型调用，耗时不可控，放在事务里会把数据库
    连接与锁一起长期占住（database-standard）。所以是「短事务读 → 调用 →
    短事务写」，不是「一个事务包住全程」。

    Args: deps, chat_session_id, payload。
    """
    async with deps.sessions() as session:
        if payload.user_text is not None:
            await mcp_writes.invalidate_pending(session, chat_session_id)
        if payload.tool_results:
            await client_receipts.record(
                session, chat_session_id, payload.tool_results
            )
        loaded = await load_context(
            session, chat_session_id=chat_session_id, payload=payload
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
    """只钉本轮文本要求；纯图片消息回 None，避免误钉旧回合文本。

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
    """这一轮用哪一路模型、哪一档。

    ⚠ 带图的这一轮走视觉档。不能整个会话都走：视觉模型的单价与延迟都高得多，
    一次截图之后每一句闲聊都按视觉计费。

    ⚠ 档位从**会话行**上取而不是从请求上取：换模型是会话级的选择，
    每次推进都由前端重报的话，工具回填那几次会漏带（那时前端手上没有它）。

    ⚠ 行上是空的只可能是**建行时还没盖默认的旧行**（见
    `session_service.create_session`）。那时退按量而不是退部署默认：这一层
    看不见订阅那一路登没登录，按配置退的话，配了却没登录的部署会让每一条
    旧会话都发不出回合。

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
    """这一件产出是不是一次成功的计划写入。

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
    """计划工具就地拦下，其余交给原来的执行面。

    ⚠ 不并进 `ServerTools`：计划写的是本服务自己的库，那一包按「转发身份头
    打 platform」组织，混在一起两种失败就分不开档了。

    Args: plans, base。
    """

    async def run(name: str, arguments: dict[str, Any]) -> Any:
        if plan_service.is_plan_tool(name):
            return await plans.run(name, arguments)
        return await base(name, arguments)

    return run


def has_image(payload: AdvanceInput) -> bool:
    """这一次里有没有图，也就是这一轮要不要走视觉档。

    两条来路：用户随这句话贴的，与工具截回来的。

    Args: payload。
    """
    if payload.user_images:
        return True
    return any(one.image() is not None for one in payload.tool_results)
