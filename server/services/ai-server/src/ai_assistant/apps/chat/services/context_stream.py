"""将容量状态更新与回合事件合并为统一异步事件流。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Callable
from contextlib import suppress
from typing import TYPE_CHECKING

from langchain_core.messages import BaseMessage

from ai_assistant.apps.chat.errors import ChatContextTooLarge
from ai_assistant.apps.chat.services.context_model import ContextModel
from ai_assistant.apps.chat.services.model_retry import RetryingModel
from lib.web import closing_iterator
from llmcore.output.payloads import ContextPayload
from llmcore.ports import ModelChoice
from llmcore.turn.budget import ToolBatchTooLarge
from llmcore.turn.loop import TurnDeps, TurnEvent, stream_turn

if TYPE_CHECKING:
    from ai_assistant.apps.chat.services.advance_service import AdvanceDeps

ContextEvent = TurnEvent | ContextPayload


def context_model(
    deps: AdvanceDeps,
    choice: ModelChoice,
    report: Callable[[ContextPayload], None],
    pinned_text: str | None,
) -> ContextModel:
    """构造本次推进使用的上下文容量模型。

    Args: deps, choice, report, pinned_text。
    """
    return ContextModel(
        model=RetryingModel(deps.model),
        summarizer=deps.summarizer(choice.profile),
        max_tokens=(
            (deps.vision_context_tokens or deps.context_tokens)
            if choice.kind == "vision"
            else deps.context_tokens
        ),
        report=report,
        pinned_text=pinned_text,
    )


async def stream_context(
    deps: TurnDeps,
    messages: list[BaseMessage],
    queue: asyncio.Queue[ContextEvent | Exception | None],
) -> AsyncGenerator[ContextEvent, None]:
    """合并产出回合事件与上下文容量状态事件。

    Args: deps, messages, queue。
    """
    worker = asyncio.create_task(_pump(deps, messages, queue))
    try:
        while True:
            item = await queue.get()
            if item is None:
                break
            if isinstance(item, Exception):
                raise item
            yield item
    finally:
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker


async def _pump(
    deps: TurnDeps,
    messages: list[BaseMessage],
    queue: asyncio.Queue[ContextEvent | Exception | None],
) -> None:
    """向事件队列推送回合事件、异常及结束信号。

    Args: deps, messages, queue。
    """
    try:
        async with closing_iterator(stream_turn(deps, messages)) as items:
            async for item in items:
                queue.put_nowait(item)
    except ToolBatchTooLarge as error:
        queue.put_nowait(ChatContextTooLarge(error.message))
    except Exception as error:
        queue.put_nowait(error)
    finally:
        queue.put_nowait(None)
