"""将当前工作面快照格式化为提示词上下文段落。"""

import json
from typing import Any, cast

MAX_CONTEXT_CHARS = 6000  # 快照文本字符上限

MAX_NAMED = 12  # 多选点名数量上限

SELECTED_ID_KEY = "selected_id"  # 单个选中项标识字段键
SELECTED_IDS_KEY = "selected_ids"  # 多个选中项标识列表键
SELECTED_KEY = "selected"  # 选中项对象或列表字段键
SELECTED_SECTION_KEY = "selected_section"  # 选中配置节字段键

_HEADING = "## 这一页此刻的样子"  # 快照段落标题

_NOTE = (  # 快照说明文案
    "上面是这一屏的**摘要**，够你认出用户说的是哪一个；"
    "要看全部画布节点、槽位或配置，用对应的读取工具再拉一次。"
)

# 快照截断提示文案
_TRUNCATED = "⚠ 快照过大，部分字段已省略；请按需读取详情，不要视为全集。"

_NOTHING_SELECTED = (  # 未选中项提示文案
    "用户此刻**没有选中**任何画布节点。他说「这个」时先问清是哪一个。"
)

# 仅限当前选中项提示文案
_ONLY_THESE = "他说「这几个」「这些」指的就是这几个，**不要扩大到别的节点**。"


def render(context: dict[str, Any] | None) -> str:
    """将工作面快照渲染为提示词文本段落，无快照时返回空串。

    Args: context。
    """
    if not context:
        return ""
    body = _dump(context)
    parts = [_HEADING, "", _selected_line(context), "```json", body, "```"]
    if json.loads(body).get("_truncated"):
        parts.append(_TRUNCATED)
    parts.append(_NOTE)
    return "\n".join(one for one in parts if one)


def _selected_line(context: dict[str, Any]) -> str:
    """生成描述当前选中对象或配置节的提示文本。

    Args: context。
    """
    chosen = _chosen_of(context)
    if not chosen:
        section = context.get(SELECTED_SECTION_KEY)
        if isinstance(section, str) and section:
            return (
                f"用户此刻选中的是配置节 `{section}`。"
                "他说「这个」「当前配置节」时指的就是它，"
                "**不要再猜别的**。"
            )
        return _NOTHING_SELECTED
    if len(chosen) == 1:
        return _describe(chosen[0])
    return _describe_many(chosen)


def _chosen_of(context: dict[str, Any]) -> list[dict[str, Any]]:
    """从快照中提取标准化的选中项字典列表。

    Args: context。
    """
    given = context.get(SELECTED_KEY)
    if isinstance(given, list):
        rows = cast("list[object]", given)
        return [
            cast("dict[str, Any]", one) for one in rows if isinstance(one, dict)
        ]
    if isinstance(given, dict):
        return [cast("dict[str, Any]", given)]
    return [{"id": one} for one in _ids_of(context)]


def _ids_of(context: dict[str, Any]) -> list[str]:
    """从快照中提取选中项标识列表。

    Args: context。
    """
    given = context.get(SELECTED_IDS_KEY)
    if isinstance(given, list):
        rows = cast("list[object]", given)
        return [one for one in rows if isinstance(one, str) and one]
    chosen_id = context.get(SELECTED_ID_KEY)
    if isinstance(chosen_id, str) and chosen_id:
        return [chosen_id]
    return []


def _describe(chosen: dict[str, Any]) -> str:
    """生成单个选中项的描述文本。

    Args: chosen。
    """
    return (
        f"用户此刻选中的是{_named(chosen)}。"
        f"{_tool_identity(chosen)}"
        "他说「这个」「当前模块」时指的就是它，**不要再猜别的**。"
    )


def _tool_identity(chosen: dict[str, Any]) -> str:
    """生成可直接用于工具调用的选中项标识提示。

    Args: chosen。
    """
    section = chosen.get("section")
    if not isinstance(section, str) or not section:
        return ""
    folder = chosen.get("folder")
    folder_id = (
        cast("dict[str, Any]", folder).get("folder_id")
        if isinstance(folder, dict)
        else None
    )
    suffix = f"、`folder_id={folder_id}`" if folder_id else ""
    return (
        f"工具参数直接用 `section={section}`、`id={chosen.get('id')}`{suffix}。"
    )


def _describe_many(chosen: list[dict[str, Any]]) -> str:
    """生成多个选中项的汇总点名描述文本。

    Args: chosen。
    """
    named = "、".join(_named(one) for one in chosen[:MAX_NAMED])
    head = f"用户此刻选中了 {len(chosen)} 个：{named}"
    if len(chosen) <= MAX_NAMED:
        return f"{head}。{_ONLY_THESE}"
    rest = len(chosen) - MAX_NAMED
    return (
        f"{head}——**这份名单在这里截断了**，还有 {rest} 个没列出来。"
        f"{_ONLY_THESE}要挨个动它们之前，先把选中集读全。"
    )


def _named(chosen: dict[str, Any]) -> str:
    """将单个选中项格式化为可读名称标识。

    Args: chosen。
    """
    label = str(chosen.get("label") or chosen.get("name") or "")[:160]
    kind = str(
        chosen.get("module_type")
        or chosen.get("type")
        or chosen.get("kind")
        or ""
    )[:64]
    chosen_id = str(chosen.get("id") or "")[:128]
    parts = [f"「{label}」" if label else "", f"（{kind}）" if kind else ""]
    parts.append(f"`{chosen_id}`" if chosen_id else "")
    return "".join(parts) or "一个说不出身份的对象"


def _dump(context: dict[str, Any]) -> str:
    """将快照序列化为受字符上限约束的 JSON 字符串。

    Args: context。
    """
    body = json.dumps(context, ensure_ascii=False, default=str)
    if len(body) <= MAX_CONTEXT_CHARS:
        return body
    priority = (
        "page",
        "selected",
        "selected_id",
        "selected_ids",
        "selected_section",
    )
    ordered = dict.fromkeys((*priority, *context))
    compact: dict[str, Any] = {"_truncated": True}
    omitted = 0
    for key in ordered:
        if key not in context or key in {"_truncated", "_omitted_fields"}:
            continue
        candidate = {**compact, key: context[key]}
        if (
            len(json.dumps(candidate, ensure_ascii=False, default=str))
            <= MAX_CONTEXT_CHARS - 64
        ):
            compact[key] = context[key]
        else:
            omitted += 1
    compact["_omitted_fields"] = omitted
    return json.dumps(compact, ensure_ascii=False, default=str)
