"""提供本轮可见技能正文与包内文本资源的按需读取能力。"""

import asyncio
import json
from typing import Any

from llmcore.skills import SkillManifest
from llmcore.skills.loader import read_resource

MAX_RESOURCE_CHARS = 12_000  # 单页资源默认最大字符数


def selected_skill(
    skills: tuple[SkillManifest, ...], name: object
) -> SkillManifest:
    """获取当前回合可见且权限匹配的技能。Args: skills, name。"""
    skill = next((one for one in skills if one.name == name), None)
    if skill is None:
        available = ", ".join(one.name for one in skills) or "无"
        raise ValueError(f"本轮未提供这个技能或权限不足；可用技能：{available}")
    return skill


def load_skill(skill: SkillManifest) -> dict[str, object]:
    """返回技能正文及资源索引信息。Args: skill。"""
    return {
        "ok": True,
        "name": skill.name,
        "title": skill.title,
        "instructions": skill.instructions(),
        "compatibility": skill.compatibility,
        "resources": list(skill.resources),
        "resource_base": f"skill://{skill.name}/",
        "next_action": "需要引用材料时调用 skills.read_resource；"
        "只使用本轮提供的工具。",
    }


async def resource_answer(
    skills: tuple[SkillManifest, ...],
    arguments: dict[str, Any],
    max_chars: int = MAX_RESOURCE_CHARS,
    *,
    max_output_chars: int = 0,
) -> dict[str, object]:
    """按行分页读取技能包内的文本资源。

    Args: skills, arguments, max_chars, max_output_chars。
    """
    skill = selected_skill(skills, arguments.get("name"))
    relative = arguments.get("path")
    if not isinstance(relative, str):
        raise ValueError("path 必须取自 skills.load 返回的资源索引")
    start = _line_number(arguments.get("start_line", 1), "start_line", 100_000)
    limit = _line_number(arguments.get("limit", 80), "limit", 200)
    result, _ = await _read_resource_page(
        skill, relative, start, limit, max_chars, max_output_chars
    )
    return result


async def read_skill_resource(
    skills: tuple[SkillManifest, ...],
    *,
    name: str,
    path: str,
    start_line: int = 1,
    limit: int = 80,
    max_output_chars: int = MAX_RESOURCE_CHARS,
) -> tuple[dict[str, object], str]:
    """按强类型参数分页读取技能资源并返回页面与单次序列化结果。

    Args: skills, name, path, start_line, limit, max_output_chars。
    """
    skill = selected_skill(skills, name)
    return await _read_resource_page(
        skill, path, start_line, limit, MAX_RESOURCE_CHARS, max_output_chars
    )


async def _read_resource_page(
    skill: SkillManifest,
    relative: str,
    start: int,
    limit: int,
    max_chars: int,
    max_output_chars: int,
) -> tuple[dict[str, object], str]:
    """读取资源文本并按行数与输出字符上限分页编码。

    Args: skill, relative, start, limit, max_chars, max_output_chars。
    """
    text = await asyncio.to_thread(read_resource, skill, relative)
    lines = text.splitlines()
    if start > max(1, len(lines)):
        raise ValueError(
            f"start_line 超出文件行数 {len(lines)}，请从第 1 行读取"
        )
    selected = _select_lines(lines[start - 1 : start - 1 + limit], max_chars)
    if not lines:
        page = _resource_page(skill.name, relative, [], start, 0)
        encoded = (
            json.dumps(page, ensure_ascii=False) if max_output_chars else ""
        )
        return page, encoded
    if not max_output_chars:
        return (
            _resource_page(skill.name, relative, selected, start, len(lines)),
            "",
        )
    while selected:
        page = _resource_page(skill.name, relative, selected, start, len(lines))
        encoded = json.dumps(page, ensure_ascii=False)
        if len(encoded) <= max_output_chars:
            return page, encoded
        selected.pop()
    raise ValueError(
        "本次预算不足以返回一个完整资源行及分页信息；请增加上下文预算"
    )


def _select_lines(window: list[str], max_chars: int) -> list[str]:
    """按正文字符上限从候选行窗口截取完整行列表。

    Args: window, max_chars。
    """
    selected: list[str] = []
    for line in window:
        if sum(len(one) + 1 for one in selected) + len(line) > max_chars:
            if not selected:
                raise ValueError(
                    f"资源单行超过 {max_chars} 字符，请将资源拆分为较短的行"
                )
            break
        selected.append(line)
    return selected


def _resource_page(
    name: str, relative: str, selected: list[str], start: int, total: int
) -> dict[str, object]:
    """构造资源分页读取结果。Args: name, relative, selected, start, total。"""
    end = start - 1 + len(selected)
    return {
        "name": name,
        "path": relative,
        "content": "\n".join(selected),
        "start_line": start,
        "end_line": end,
        "total_lines": total,
        "has_more": end < total,
        "next_line": end + 1 if end < total else None,
    }


def _line_number(value: object, name: str, maximum: int) -> int:
    """校验并规范化分页行号参数。Args: value, name, maximum。"""
    if type(value) is not int or not 1 <= value <= maximum:
        raise ValueError(f"{name} 必须是 1 到 {maximum} 的整数")
    return value
