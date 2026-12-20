"""提供会话执行计划的校验、提示词渲染与持久化工具能力（ADR-0024）。"""

import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from typing import Any, cast

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.models import ChatSession

# 数据库异步会话工厂类型
SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]

MAX_PLAN_ITEMS = 30  # 单份计划最大条目数
MAX_ITEM_TITLE_CHARS = 200  # 计划标题与条目标题字符上限
MAX_NOTE_CHARS = 500  # 计划条目备注字符上限

PLAN_WRITE = "plan.write"  # 计划写入工具名

# 合法条目状态
ITEM_STATUSES = ("pending", "in_progress", "done", "skipped", "failed")
TERMINAL_STATUSES = frozenset({"done", "skipped", "failed"})  # 终态条目状态集合

PLAN_STATES = ("active", "done")  # 合法计划状态


class PlanInvalid(ValueError):
    """表示计划工具入参不符合格式或约束要求。"""


@dataclass(frozen=True)
class PlanUpdate:
    """表示待推送给前端的最新计划快照事件。"""

    plan: dict[str, Any]


def is_plan_tool(name: str) -> bool:
    """判断工具名是否属于计划子系统。

    Args: name。
    """
    return name == PLAN_WRITE


def plan_of(arguments: dict[str, Any]) -> dict[str, Any]:
    """校验并将计划写入参数规整为合法计划结构。

    Args: arguments。
    """
    given = arguments.get("items")
    if not isinstance(given, list) or not given:
        raise PlanInvalid("items 必须是非空列表")
    raw = cast("list[object]", given)
    if len(raw) > MAX_PLAN_ITEMS:
        raise PlanInvalid(f"计划最多 {MAX_PLAN_ITEMS} 项，拆小一点")
    items = [_item_of(one) for one in raw]
    _keep_single_in_progress(items)
    title = str(arguments.get("title") or "").strip()[:MAX_ITEM_TITLE_CHARS]
    return {"title": title, "state": _state_of(items), "items": items}


def _item_of(given: object) -> dict[str, Any]:
    """校验并规整单个计划条目对象。

    Args: given。
    """
    if not isinstance(given, dict):
        raise PlanInvalid("每一项必须是对象")
    body = cast("dict[str, object]", given)
    title = str(body.get("title") or "").strip()
    if not title:
        raise PlanInvalid("每一项都要有 title")
    status = str(body.get("status") or "pending")
    if status not in ITEM_STATUSES:
        raise PlanInvalid(f"status 只认 {'/'.join(ITEM_STATUSES)}")
    note = str(body.get("note") or "").strip()
    return {
        "title": title[:MAX_ITEM_TITLE_CHARS],
        "status": status,
        "note": note[:MAX_NOTE_CHARS],
    }


def _keep_single_in_progress(items: list[dict[str, Any]]) -> None:
    """确保计划条目中至多只有一项处于进行中状态。

    Args: items。
    """
    seen = False
    for item in items:
        if item["status"] != "in_progress":
            continue
        if seen:
            item["status"] = "pending"
        seen = True


def _state_of(items: list[dict[str, Any]]) -> str:
    """根据条目状态计算计划整体状态。

    Args: items。
    """
    done = all(one["status"] in TERMINAL_STATUSES for one in items)
    return "done" if done else "active"


def render(plan: dict[str, Any] | None) -> str:
    """将活跃计划渲染为供提示词使用的文本段落。

    Args: plan。
    """
    if plan is None or plan.get("state") != "active":
        return ""
    given = plan.get("items")
    if not isinstance(given, list) or not given:
        return ""
    items = [_as_item(one) for one in cast("list[object]", given)]
    lines = [_line_of(index, one) for index, one in enumerate(items, start=1)]
    current = _current_line(items)
    header = str(plan.get("title") or "").strip()
    parts = [
        f"## 当前计划{f'：{header}' if header else ''}",
        "",
        *lines,
        "",
        current,
        "完成当前项后**立刻**用 `plan.write` 整份更新状态，再开下一项。",
    ]
    return "\n".join(one for one in parts if one)


_MARKS = {  # 计划条目状态的文本标记映射
    "pending": "[ ]",
    "in_progress": "[>]",
    "done": "[x]",
    "skipped": "[-]",
    "failed": "[!]",
}


def _as_item(given: object) -> dict[str, object]:
    """将读取的计划条目规整为字典结构。

    Args: given。
    """
    if not isinstance(given, dict):
        return {}
    return cast("dict[str, object]", given)


def _line_of(index: int, item: dict[str, object]) -> str:
    """格式化单条计划项目的展示文本行。

    Args: index, item。
    """
    mark = _MARKS.get(str(item.get("status")), "[ ]")
    note = str(item.get("note") or "").strip()
    tail = f"（{note}）" if note else ""
    return f"{index}. {mark} {item.get('title')}{tail}"


def _current_line(items: list[dict[str, object]]) -> str:
    """生成指示当前执行项或下一待办项的提示语句。

    Args: items。
    """
    for index, item in enumerate(items, start=1):
        if item.get("status") == "in_progress":
            return f"你正在做第 {index} 项：**{item.get('title')}**。"
    for index, item in enumerate(items, start=1):
        if item.get("status") == "pending":
            return (
                f"下一项是第 {index} 项：**{item.get('title')}**。"
                "开始做之前先把它标成 in_progress。"
            )
    return ""


@dataclass
class PlanTools:
    """执行面向指定聊天会话的计划读写工具。"""

    sessions: SessionFactory
    chat_session_id: uuid.UUID
    latest: dict[str, Any] | None = field(default=None)  # 最近写入的计划快照

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """校验并持久化执行指定的计划工具。

        Args: name, arguments。
        """
        if name != PLAN_WRITE:
            raise PlanInvalid(f"没有这个计划工具：{name}")
        plan = plan_of(arguments)
        async with self.sessions() as session:
            await session.execute(
                update(ChatSession)
                .where(ChatSession.id == self.chat_session_id)
                .values(plan_json=plan)
            )
        self.latest = plan
        done = sum(
            1 for one in plan["items"] if one["status"] in TERMINAL_STATUSES
        )
        return {
            "ok": True,
            "plan": plan,
            "state": plan["state"],
            "done": done,
            "total": len(plan["items"]),
        }
