#!/usr/bin/env python3
"""前端组件与脚本风格检查闸。

校验组件与组合式函数规模、属性数量、模板嵌套、列表键、资源释放、竞态防护、格式化与色值。
"""

from __future__ import annotations

import re
from pathlib import Path

import _report
from _report import (
    STYLE,
    Violation,
    at,
    iter_files,
    main,
    read,
    strip_ts_comments,
    web_members,
    web_sources,
)

MAX_SFC_LINES = 700  # 单文件组件行数上限。
MAX_COMPOSABLE_LINES = 350  # 组合式函数与状态模块行数上限。
COMPOSABLE_STATE_SUFFIX = "State.ts"  # 有状态组合式辅助文件后缀。
VUE_IMPORT = re.compile(r"""from\s+['"]vue['"]""")  # 依赖核心视图库的导入模式。
OVERSIZED_STATE_DEBT: frozenset[str] = frozenset()  # 存量超限状态文件豁免集。
MAX_PROPS = 12  # 单组件允许声明的最大属性数。
MAX_TEMPLATE_DEPTH = 8  # 模板元素允许的最大嵌套层数。

TOKENS_PACKAGE = "tokens"  # 设计令牌包目录名。
# 手工请求序号领号匹配模式。
SEQUENCE_CLAIM = re.compile(
    r"(?:const|let)\s+(?P<own>\w*[Mm]ine\w*|\w*[Ss]eq\w*)\s*="
    r"\s*(?:\+\+\s*)?(?P<counter>\w+)"
)
# 手工请求序号比较匹配模式。
SEQUENCE_COMPARE = re.compile(r"\b(\w*[Mm]ine\w*)\s*[!=]==\s*(\w+)")
RACED_FETCH = "useRacedFetch"  # 统一竞态防护工具函数名。
# 需要显式释放的长生命周期资源创建模式。
LONG_LIVED = re.compile(
    r"\bsetInterval\s*\(|\bsetTimeout\s*\(|addEventListener\s*\("
    r"|new\s+(?:Resize|Intersection|Mutation)Observer|echarts\.init"
    r"|new\s+WebSocket"
)
# 资源清理生命周期或工具调用匹配模式。
CLEANUP = re.compile(
    r"onUnmounted|onBeforeUnmount|onScopeDispose|useEventListener"
)
# 使用数组索引作为列表键的匹配模式。
INDEX_KEY = re.compile(r""":key\s*=\s*["'](?:index|idx|i)["']""")
# 组件内就地时间格式化匹配模式。
INLINE_FORMAT = re.compile(
    r"toLocaleString\s*\(|toLocaleDateString\s*\(|new Date\s*\("
)
# 样式中的硬编码颜色值匹配模式。
HARDCODED_COLOR = re.compile(
    r"#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(\s*\d|\bhsla?\s*\(\s*\d"
)
# 组件属性声明块匹配模式。
DEFINE_PROPS = re.compile(r"defineProps<\{(?P<body>[\s\S]*?)\}>")
# 单文件组件样式块匹配模式。
STYLE_BLOCK = re.compile(r"<style[^>]*>(?P<body>[\s\S]*?)</style>")
# 模板块匹配模式。
TEMPLATE_BLOCK = re.compile(
    r"<template>(?P<body>[\s\S]*?)</template>\s*(?=<script|<style|$)"
)
# 模板起始标签匹配模式。
OPEN_TAG = re.compile(
    r"<(?P<name>[A-Za-z][\w.-]*)(?P<attrs>[^>]*?)(?P<self>/?)>"
)
CLOSE_TAG = re.compile(r"</(?P<name>[A-Za-z][\w.-]*)>")  # 模板闭合标签模式。
# 无需闭合的空元素标签集合。
VOID_TAGS = frozenset({"br", "hr", "img", "input", "source", "use", "path"})
# 不计入嵌套层数的透明结构标签集合。
TRANSPARENT_TAGS = frozenset(
    {
        "template",
        "slot",
        "Teleport",
        "Transition",
        "TransitionGroup",
        "KeepAlive",
    }
)


def _components() -> list[Path]:
    """收集全部单文件组件路径。"""
    return [path for path in web_sources() if path.suffix == ".vue"]


def _is_composable_state(path: Path) -> bool:
    """判断文件是否为有状态组合式辅助模块。

    Args: path。
    """
    return path.name.endswith(COMPOSABLE_STATE_SUFFIX) and bool(
        VUE_IMPORT.search(read(path))
    )


def _composables() -> list[Path]:
    """收集全部组合式函数与有状态辅助模块路径。"""
    return [
        path
        for path in web_sources()
        if path.suffix == ".ts"
        and (path.name.startswith("use") or _is_composable_state(path))
    ]


def _lines(path: Path) -> int:
    """统计指定文件的总行数。

    Args: path。
    """
    return len(read(path).splitlines())


def check_component_size() -> list[Violation]:
    """检查单文件组件与组合式函数是否超过行数上限。"""
    found: list[Violation] = []
    limits = (
        (_components(), MAX_SFC_LINES),
        (_composables(), MAX_COMPOSABLE_LINES),
    )
    for paths, limit in limits:
        for path in paths:
            if at(path) in OVERSIZED_STATE_DEBT:
                continue
            lines = _lines(path)
            if lines > limit:
                found.append(
                    Violation(
                        f"不许超过 {limit} 行",
                        at(path),
                        f"{lines} 行；逻辑抽进组合式函数或拆子组件",
                    )
                )
    return found


def check_state_debt_is_current() -> list[Violation]:
    """检查存量超限豁免表中的条目是否仍然有效。"""
    found: list[Violation] = []
    for entry in sorted(OVERSIZED_STATE_DEBT):
        path = _report.ROOT / entry
        if path.is_file() and _lines(path) > MAX_COMPOSABLE_LINES:
            continue
        found.append(
            Violation(
                "超限欠账表里的条目已经还清或不存在",
                entry,
                "删掉它，别让欠账表变成许愿池",
            )
        )
    return found


def check_props_count() -> list[Violation]:
    """检查单组件声明的属性数量是否超过上限。"""
    found: list[Violation] = []
    for path in _components():
        match = DEFINE_PROPS.search(read(path))
        if match is None:
            continue
        count = len(
            [
                line
                for line in match.group("body").splitlines()
                if re.match(r"\s*[A-Za-z_$][\w$]*\??\s*:", line)
            ]
        )
        if count > MAX_PROPS:
            found.append(
                Violation(
                    f"props 不许超过 {MAX_PROPS} 个",
                    at(path),
                    f"{count} 个；相关的聚成一个对象 prop",
                )
            )
    return found


def _template_depth(body: str) -> int:
    """计算模板正文中的最大标签嵌套层数。

    Args: body。
    """
    depth = 0
    deepest = 0
    for token in re.finditer(r"<[^>]+>", body):
        text = token.group(0)
        close = CLOSE_TAG.fullmatch(text)
        if close is not None:
            if close.group("name") not in TRANSPARENT_TAGS:
                depth = max(depth - 1, 0)
            continue
        opened = OPEN_TAG.fullmatch(text)
        if opened is None or opened.group("self"):
            continue
        name = opened.group("name")
        if name in VOID_TAGS or name in TRANSPARENT_TAGS:
            continue
        depth += 1
        deepest = max(deepest, depth)
    return deepest


def check_template_nesting() -> list[Violation]:
    """检查组件模板嵌套深度是否超过上限。"""
    found: list[Violation] = []
    for path in _components():
        match = TEMPLATE_BLOCK.search(read(path))
        if match is None:
            continue
        depth = _template_depth(match.group("body"))
        if depth > MAX_TEMPLATE_DEPTH:
            found.append(
                Violation(
                    f"模板嵌套不许超过 {MAX_TEMPLATE_DEPTH} 层",
                    at(path),
                    f"{depth} 层；拆子组件",
                )
            )
    return found


def check_v_for_key_is_stable() -> list[Violation]:
    """检查列表渲染键是否使用数组索引。"""
    found: list[Violation] = []
    for path in _components():
        for number, line in enumerate(read(path).splitlines(), start=1):
            if INDEX_KEY.search(line):
                found.append(
                    Violation(
                        "v-for 的 key 不许用索引",
                        at(path, number),
                        "删中间一项会让其余整体错位、本地状态串行",
                    )
                )
    return found


# 组合式函数导出体匹配模式。
COMPOSABLE_BODY = re.compile(
    r"export\s+(?:function\s+use[A-Z]\w*(?:<[^>{]*>)?\s*\("
    r"|const\s+use[A-Z]\w*\s*=)[\s\S]*"
)
# 状态模块清理函数导出匹配模式。
STATE_DISPOSE_EXPORT = re.compile(
    r"\bexport\s+(?:function|const)\s+"
    r"(?:stop|clear|dispose|cleanup|destroy)\w*\b"
)
# 长生命周期资源释放调用匹配模式。
STATE_RELEASE = re.compile(
    r"\bclearTimeout\s*\(|\bclearInterval\s*\(|removeEventListener\s*\("
    r"|\.disconnect\s*\(|\.dispose\s*\(|\.close\s*\("
)


def _owned_scope(path: Path) -> str:
    """提取组件或组合式函数自身持有资源的代码范围。

    Args: path。
    """
    text = strip_ts_comments(read(path))
    if path.suffix == ".vue" or _is_composable_state(path):
        return text
    match = COMPOSABLE_BODY.search(text)
    return match.group(0) if match else ""


def _has_cleanup(path: Path, text: str) -> bool:
    """判断指定代码范围是否包含配套的资源释放逻辑。

    Args: path, text。
    """
    if CLEANUP.search(text):
        return True
    if _is_composable_state(path):
        return bool(
            STATE_DISPOSE_EXPORT.search(text) and STATE_RELEASE.search(text)
        )
    return False


def check_unmount_cleans_up() -> list[Violation]:
    """检查创建长生命周期资源的组件与组合式函数是否配套清理逻辑。"""
    found: list[Violation] = []
    for path in [*_components(), *_composables()]:
        text = _owned_scope(path)
        if LONG_LIVED.search(text) and not _has_cleanup(path, text):
            found.append(
                Violation(
                    "卸载必须清理",
                    at(path),
                    "定时器 / 监听 / Observer / 实例都要在 onUnmounted 里释放",
                )
            )
    return found


def check_race_guards_come_from_one_place() -> list[Violation]:
    """检查应用壳中是否存在自定义序号法竞态防护代码。"""
    found: list[Violation] = []
    for path in web_sources():
        if "app" not in path.parts:
            continue
        text = strip_ts_comments(read(path))
        if RACED_FETCH in text:
            continue
        claim = SEQUENCE_CLAIM.search(text)
        if claim is None or not SEQUENCE_COMPARE.search(text):
            continue
        found.append(
            Violation(
                "竞态防护只许用 useRacedFetch",
                at(path),
                f"{claim.group(0)}；手搓一份就会漏路径，而漏了不报错",
            )
        )
    return found


def check_formatting_is_centralised() -> list[Violation]:
    """检查组件内是否存在就地时间格式化或日期构造调用。"""
    found: list[Violation] = []
    for path in _components():
        text = strip_ts_comments(read(path))
        match = INLINE_FORMAT.search(text)
        if match is not None:
            found.append(
                Violation(
                    "组件里不许就地格式化时间",
                    at(path),
                    f"{match.group(0)}；走统一的格式化函数",
                )
            )
    return found


def _style_bodies(path: Path) -> list[str]:
    """提取样式文件或单文件组件中的全部样式块正文。

    Args: path。
    """
    text = read(path)
    if path.suffix in STYLE:
        return [text]
    return [match.group("body") for match in STYLE_BLOCK.finditer(text)]


def check_no_hardcoded_colors() -> list[Violation]:
    """检查非令牌包样式中是否存在硬编码色值。"""
    found: list[Violation] = []
    for path in _styled_files():
        if TOKENS_PACKAGE in path.parts:
            continue
        for body in _style_bodies(path):
            match = HARDCODED_COLOR.search(strip_ts_comments(body))
            if match is not None:
                found.append(
                    Violation(
                        "禁止硬编码色值",
                        at(path),
                        f"{match.group(0)}；用 var(--…)",
                    )
                )
    return found


def _styled_files() -> list[Path]:
    """收集全部单文件组件与前端样式文件路径。"""
    found = list(_components())
    for member in web_members():
        found.extend(iter_files(member / "src", STYLE))
    return found


CHECKS = (  # 本闸执行的全部检查项。
    check_component_size,
    check_state_debt_is_current,
    check_props_count,
    check_template_nesting,
    check_v_for_key_is_stable,
    check_unmount_cleans_up,
    check_race_guards_come_from_one_place,
    check_formatting_is_centralised,
    check_no_hardcoded_colors,
)


if __name__ == "__main__":
    raise SystemExit(main("TS/Vue 风格检查", CHECKS))
