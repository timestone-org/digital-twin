"""构造每轮对话末尾注入的当前工作面与计划状态消息块。"""

from collections.abc import Sequence
from typing import Any

from langchain_core.messages import BaseMessage, HumanMessage

from ai_assistant.apps.chat.services.context_tags import STATE_SLOT
from ai_assistant.apps.chat.services.perception import surface_context
from ai_assistant.apps.chat.services.planning import plan as plan_service

# 状态块起始标记
_OPEN = '<当前状态 说明="系统每轮自动注入的实时快照，不是用户说的话">'
_CLOSE = "</当前状态>"  # 状态块结束标记


def render(context: dict[str, Any] | None, plan: dict[str, Any] | None) -> str:
    """将当前工作面快照与计划渲染为状态文本，无内容时返回空串。

    Args: context, plan。
    """
    parts = [surface_context.render(context), plan_service.render(plan)]
    body = "\n\n".join(one for one in parts if one)
    if not body:
        return ""
    return f"{_OPEN}\n\n{body}\n\n{_CLOSE}"


def messages_of(
    context: dict[str, Any] | None, plan: dict[str, Any] | None
) -> list[BaseMessage]:
    """生成挂载于对话末尾的状态消息列表，无内容时返回空列表。

    Args: context, plan。
    """
    body = render(context, plan)
    return (
        [HumanMessage(content=body, additional_kwargs={STATE_SLOT: True})]
        if body
        else []
    )


def current_view(
    messages: Sequence[BaseMessage],
    context: dict[str, Any] | None,
    plans: plan_service.PlanTools,
) -> list[BaseMessage]:
    """返回将最新状态消息置于末尾的消息视图。

    Args: messages, context, plans。
    """
    retained = [
        one for one in messages if not one.additional_kwargs.get(STATE_SLOT)
    ]
    latest = plans.latest
    if latest is None:
        return retained + [
            one for one in messages if one.additional_kwargs.get(STATE_SLOT)
        ]
    return retained + messages_of(context, latest)
