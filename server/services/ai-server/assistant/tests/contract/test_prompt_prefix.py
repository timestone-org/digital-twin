"""验证助手上下文前缀在多轮对话与会话间的稳定性契约。"""

import json
import uuid
from typing import Any

from langchain_core.messages import BaseMessage

from ai_assistant.apps.chat.models import ChatMessage
from ai_assistant.apps.chat.services.advance_service import (
    AdvanceInput,
    assemble,
)
from ai_assistant.apps.chat.services.intent.select import specs_for
from ai_assistant.apps.chat.services.memory.prompt import build_system_prompt
from ai_assistant.settings import HISTORY_DROP_STEP, MAX_HISTORY_MESSAGES
from llmcore.memory import Summary, history, summarize
from llmcore.tools.shapes import openai_schema

SURFACE = "dashboard-editor"  # 测试使用的工作面标识

VOLATILE_HEADINGS = ("## 这一页此刻的样子", "## 当前计划")  # 易变段落标题集合


def _row(role: str, body: dict[str, Any], seq: int) -> ChatMessage:
    """构造单条测试聊天消息。Args: role, body, seq。"""
    return ChatMessage(
        session_id=uuid.uuid4(), seq=seq, role=role, content_json=body
    )


def _talk(count: int) -> list[ChatMessage]:
    """构造指定条数的问答历史消息。Args: count。"""
    return [
        _row(
            "user" if index % 2 else "assistant",
            {"text": f"第 {index} 句"},
            seq=index,
        )
        for index in range(1, count + 1)
    ]


def _snapshot(label: str) -> dict[str, Any]:
    """构造测试用的工作面快照。Args: label。"""
    return {
        "node_count": 3,
        "selected_id": f"n-{label}",
        "selected": {"id": f"n-{label}", "label": label},
    }


def _plan(current: str) -> dict[str, Any]:
    """构造测试用的当前执行计划。Args: current。"""
    return {
        "title": "绑完整屏",
        "state": "active",
        "items": [{"title": current, "status": "in_progress", "note": ""}],
    }


def _wire(messages: list[BaseMessage]) -> str:
    """将消息列表序列化为前缀对比文本。Args: messages。"""
    head, rest = messages[0], messages[1:]
    tools = [openai_schema(spec) for spec in specs_for(SURFACE, None)]
    parts = [
        str(head.content),
        json.dumps(tools, ensure_ascii=False),
        *(
            json.dumps(one.model_dump(), ensure_ascii=False, default=str)
            for one in rest
        ),
    ]
    return "\n".join(parts)


def _turn(
    rows: list[ChatMessage],
    text: str,
    label: str,
    current: str,
    summary: Summary | None = None,
) -> list[BaseMessage]:
    """组装单轮对话的完整消息序列。

    Args: rows, text, label, current, summary。
    """
    return assemble(
        payload=AdvanceInput(
            surface_kind=SURFACE,
            surface_label="大屏编辑器",
            user_text=text,
            surface_context=_snapshot(label),
        ),
        rows=rows,
        plan=_plan(current),
        summary=summary,
    )


def test_the_stable_head_survives_a_new_turn() -> None:
    """验证相邻轮次变化时系统提示词与历史前缀保持不变。"""
    first = _talk(6)
    earlier = _turn(first, "把这个卡片标题改掉", "卡片甲", "读画布")
    later = _turn(
        [*first, _row("user", {"text": "把这个卡片标题改掉"}, seq=7)],
        "再绑一个槽",
        "卡片乙",
        "绑温度槽",
    )

    stable = _wire([earlier[0], *history.replay(first)])
    assert _wire(later).startswith(stable)


def test_the_resident_prompt_carries_nothing_volatile() -> None:
    """验证常驻系统提示词不包含易变段落标题。"""
    body = build_system_prompt(SURFACE, surface_label="大屏编辑器")
    for heading in VOLATILE_HEADINGS:
        assert heading not in body


def test_the_resident_prompt_says_the_skill_loader_must_run_alone() -> None:
    """验证常驻系统提示词声明技能加载工具须单独调用。"""
    body = build_system_prompt(SURFACE, surface_label="大屏编辑器")

    assert "`skills.load` 必须单独调用" in body


def test_the_resident_prompt_is_the_same_for_every_session() -> None:
    """验证同一工作面下不同会话获得一致的常驻提示词。"""
    one = _turn(_talk(2), "改标题", "卡片甲", "读画布")
    other = _turn(_talk(9), "绑点位", "卡片乙", "绑温度槽")
    assert str(one[0].content) == str(other[0].content)


def test_the_history_window_only_slides_on_a_step() -> None:
    """验证历史窗口起点仅按步长滑动。"""
    over = MAX_HISTORY_MESSAGES + 1
    seen = {
        history.window(_talk(count), MAX_HISTORY_MESSAGES)[0].seq
        for count in range(over, over + HISTORY_DROP_STEP)
    }
    assert len(seen) == 1

    moved = history.window(
        _talk(over + HISTORY_DROP_STEP), MAX_HISTORY_MESSAGES
    )[0].seq
    assert moved > next(iter(seen))


def _stored() -> Summary:
    """构造测试用的已存储对话摘要。"""
    return Summary(
        through_seq=7, text="更早那截的结论", model="default:summary"
    )


def test_the_summary_holds_still_inside_one_step() -> None:
    """验证同一滑窗步长内已存摘要及其前缀保持稳定。"""
    stored = _stored()
    first = _talk(6)
    earlier = _turn(first, "改标题", "卡片甲", "读画布", stored)
    later = _turn(
        [*first, _row("user", {"text": "改标题"}, seq=7)],
        "再绑一个槽",
        "卡片乙",
        "绑温度槽",
        stored,
    )

    stable = _wire(
        [
            earlier[0],
            *summarize.messages_of(stored),
            *history.with_user_requests(first, []),
        ]
    )
    assert _wire(later).startswith(stable)


def test_the_summary_sits_between_the_resident_prompt_and_the_history() -> None:
    """验证摘要消息位于常驻提示词与历史消息之间。"""
    said = _turn(_talk(4), "改标题", "卡片甲", "读画布", _stored())

    assert "更早那截的结论" in str(said[1].content)


def test_no_summary_leaves_the_shape_exactly_as_it_was() -> None:
    """验证无摘要时消息序列与未传入摘要完全一致。"""
    rows = _talk(4)

    assert _wire(_turn(rows, "改标题", "卡片甲", "读画布")) == _wire(
        _turn(rows, "改标题", "卡片甲", "读画布", None)
    )
