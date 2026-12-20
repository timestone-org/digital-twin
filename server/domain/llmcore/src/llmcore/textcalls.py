"""解析并提取模型正文文本中的工具调用声明，同时移除对应标签块。"""

import json
import re
from dataclasses import dataclass
from typing import Any, cast

MAX_SALVAGED = 8  # 单段文本最多提取的工具调用数

# 已闭合的工具调用标签块
_BLOCK = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.S)
# 未闭合的工具调用残留片段
_UNCLOSED = re.compile(r"<tool_call>(?!.*?</tool_call>).*\Z", re.S)

# 函数式工具调用标签匹配规则
_FUNCTION = re.compile(r"<function=([^>\s]+)\s*>\s*(.*?)\s*</function>", re.S)
# 函数式参数标签匹配规则
_PARAMETER = re.compile(
    r"<parameter=([^>\s]+)\s*>\s*(.*?)\s*</parameter>", re.S
)


@dataclass(frozen=True)
class TextCall:
    """表示从正文文本中提取的单次工具调用。"""

    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class Salvaged:
    """表示正文解析后的工具调用列表与清理后文本。"""

    calls: tuple[TextCall, ...]
    # 清理标签块后的正文文本
    text: str


def salvage(text: str, known: frozenset[str]) -> Salvaged:
    """从正文中提取已知工具调用并移除对应标签块。Args: text, known。"""
    if not known or "<tool_call>" not in text:
        return Salvaged(calls=(), text=text)
    found: list[TextCall] = []
    for block in _BLOCK.finditer(text):
        one = _call_of(block.group(1), known)
        if one is not None and len(found) < MAX_SALVAGED:
            found.append(one)
    if not found:
        return Salvaged(calls=(), text=text)
    return Salvaged(calls=tuple(found), text=_without_blocks(text))


def _without_blocks(text: str) -> str:
    """移除正文中的已闭合与未闭合工具调用片段。Args: text。"""
    return _UNCLOSED.sub("", _BLOCK.sub("", text)).strip()


def _call_of(body: str, known: frozenset[str]) -> TextCall | None:
    """解析单个标签块内的已知工具调用。Args: body, known。"""
    made = _as_function(body) or _as_json(body)
    if made is None or made.name not in known:
        return None
    return made


def _as_function(body: str) -> TextCall | None:
    """按函数标签格式解析工具调用。Args: body。"""
    matched = _FUNCTION.search(body)
    if matched is None:
        return None
    arguments = {
        key: _valued(raw) for key, raw in _PARAMETER.findall(matched.group(2))
    }
    return TextCall(name=matched.group(1).strip(), arguments=arguments)


def _as_json(body: str) -> TextCall | None:
    """按 JSON 对象格式解析工具调用。Args: body。"""
    payload = _mapping(body)
    name = payload.get("name")
    if not isinstance(name, str) or not name:
        return None
    return TextCall(
        name=name, arguments=_arguments_of(payload.get("arguments"))
    )


def _mapping(body: str) -> dict[str, object]:
    """将文本解析为键值字典，无效时返回空字典。Args: body。"""
    try:
        loaded: Any = json.loads(body)
    except ValueError:
        return {}
    if not isinstance(loaded, dict):
        return {}
    return {
        str(key): value for key, value in cast("dict[Any, Any]", loaded).items()
    }


def _arguments_of(given: object) -> dict[str, Any]:
    """提取工具调用参数字典，非字典输入返回空字典。Args: given。"""
    if not isinstance(given, dict):
        return {}
    return {
        str(key): value for key, value in cast("dict[Any, Any]", given).items()
    }


def _valued(raw: str) -> Any:
    """将参数原始文本解析为结构化值或保留原文本。Args: raw。"""
    body = raw.strip()
    try:
        return json.loads(body)
    except ValueError:
        return body
