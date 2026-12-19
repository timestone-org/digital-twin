#!/usr/bin/env python3
"""TS/Vue 风格闸：code-style-typescript.md §3、§5、§6.3、§8、§10。

这一节的缺陷大部分**不会报错**，只会表现为「偶尔不更新」或「越用越卡」：
卸载不清理的定时器让大屏开几天就吃满内存，索引做 key 让删中间一项后
其余整体错位，而硬编码色值在换肤时第一个露馅。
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

MAX_SFC_LINES = 700
MAX_COMPOSABLE_LINES = 350
# 组合式函数的另一种拆法：`useX.ts` 只是薄壳，状态与逻辑住在 `*State.ts`。
# 不认它的话，上限恰好放过了最大的那几份有状态文件
COMPOSABLE_STATE_SUFFIX = "State.ts"
VUE_IMPORT = re.compile(r"""from\s+['"]vue['"]""")
# 已超限的存量 `*State.ts`：当前已全部归零，不许新增
OVERSIZED_STATE_DEBT: frozenset[str] = frozenset()
MAX_PROPS = 12
# ⚠ 8 层给 `AppShell/DtModal > 网格布局 > 分区卡片 > 表单项` 留足余量，
# 同时仍拦得住深层 div 汤。
MAX_TEMPLATE_DEPTH = 8

TOKENS_PACKAGE = "tokens"
# 手搓的序号法竞态防护。⚠ 认的是「领号 + 拿自己的号跟当前号比」这一对：
# 单独出现的 `sequence` 只是个普通变量，配上比较才是在自己实现竞态防护
SEQUENCE_CLAIM = re.compile(
    r"(?:const|let)\s+(?P<own>\w*[Mm]ine\w*|\w*[Ss]eq\w*)\s*="
    r"\s*(?:\+\+\s*)?(?P<counter>\w+)"
)
SEQUENCE_COMPARE = re.compile(r"\b(\w*[Mm]ine\w*)\s*[!=]==\s*(\w+)")
RACED_FETCH = "useRacedFetch"
# 生命周期长于渲染的东西，都必须在卸载时清理
LONG_LIVED = re.compile(
    r"\bsetInterval\s*\(|\bsetTimeout\s*\(|addEventListener\s*\("
    r"|new\s+(?:Resize|Intersection|Mutation)Observer|echarts\.init"
    r"|new\s+WebSocket"
)
CLEANUP = re.compile(
    r"onUnmounted|onBeforeUnmount|onScopeDispose|useEventListener"
)
# 用索引做 key 会让「删除中间一项」变成「最后一项消失、其余全部错位」
INDEX_KEY = re.compile(r""":key\s*=\s*["'](?:index|idx|i)["']""")
# 时区与格式会散落成十几种，格式化必须集中在一处
INLINE_FORMAT = re.compile(
    r"toLocaleString\s*\(|toLocaleDateString\s*\(|new Date\s*\("
)
# 主题切换时硬编码色是第一个出问题的地方
HARDCODED_COLOR = re.compile(
    r"#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(\s*\d|\bhsla?\s*\(\s*\d"
)
DEFINE_PROPS = re.compile(r"defineProps<\{(?P<body>[\s\S]*?)\}>")
STYLE_BLOCK = re.compile(r"<style[^>]*>(?P<body>[\s\S]*?)</style>")
TEMPLATE_BLOCK = re.compile(
    r"<template>(?P<body>[\s\S]*?)</template>\s*(?=<script|<style|$)"
)
OPEN_TAG = re.compile(
    r"<(?P<name>[A-Za-z][\w.-]*)(?P<attrs>[^>]*?)(?P<self>/?)>"
)
CLOSE_TAG = re.compile(r"</(?P<name>[A-Za-z][\w.-]*)>")
VOID_TAGS = frozenset({"br", "hr", "img", "input", "source", "use", "path"})
# ⚠ 这些不是 DOM 层级：`<template>` 只是插槽与 v-if 的载体，`<slot>` 是内容
# 的占位、自己不落节点，Teleport / Transition 也不渲染自己的节点。
# 把它们算进嵌套会让「拆子组件」变成无解。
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
    return [path for path in web_sources() if path.suffix == ".vue"]


def _is_composable_state(path: Path) -> bool:
    return path.name.endswith(COMPOSABLE_STATE_SUFFIX) and bool(
        VUE_IMPORT.search(read(path))
    )


def _composables() -> list[Path]:
    return [
        path
        for path in web_sources()
        if path.suffix == ".ts"
        and (path.name.startswith("use") or _is_composable_state(path))
    ]


def _lines(path: Path) -> int:
    return len(read(path).splitlines())


def check_component_size() -> list[Violation]:
    """单文件组件 ≤700 行，组合式函数 ≤350 行。

    ⚠ 超了几乎总是因为逻辑写在了组件里——组合式函数能被独立单元测试，
    组件只能被挂载测试。
    """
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
    """欠账表里的文件必须仍然存在且仍然超限——还清了就删掉那一条。"""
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
    """props ≤12 个，相关的聚成一个对象 prop。"""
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
    """模板嵌套 ≤8 层，超了拆子组件。"""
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
    """`v-for` 的 key 用业务 id，不用数组索引。"""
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


COMPOSABLE_BODY = re.compile(
    r"export\s+(?:function\s+use[A-Z]\w*(?:<[^>{]*>)?\s*\("
    r"|const\s+use[A-Z]\w*\s*=)[\s\S]*"
)
STATE_DISPOSE_EXPORT = re.compile(
    r"\bexport\s+(?:function|const)\s+"
    r"(?:stop|clear|dispose|cleanup|destroy)\w*\b"
)
STATE_RELEASE = re.compile(
    r"\bclearTimeout\s*\(|\bclearInterval\s*\(|removeEventListener\s*\("
    r"|\.disconnect\s*\(|\.dispose\s*\(|\.close\s*\("
)


def _owned_scope(path: Path) -> str:
    """组件/组合式函数**自己**创建资源的那段代码。

    ⚠ 模块级单例（toast 队列这类）不在此列：它有自己的显式 clear()，
    不是每个组件各持一份，按组件卸载去清反而会把别人的消息一起清掉。
    """
    text = strip_ts_comments(read(path))
    if path.suffix == ".vue" or _is_composable_state(path):
        return text
    match = COMPOSABLE_BODY.search(text)
    return match.group(0) if match else ""


def _has_cleanup(path: Path, text: str) -> bool:
    if CLEANUP.search(text):
        return True
    if _is_composable_state(path):
        return bool(
            STATE_DISPOSE_EXPORT.search(text) and STATE_RELEASE.search(text)
        )
    return False


def check_unmount_cleans_up() -> list[Violation]:
    """⚠ 大屏一开就是几天，一次泄漏会持续累积。"""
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
    """⚠ 手搓的竞态防护每份都可能漏一条路径，而漏了不会报错。

    只会表现为「界面偶尔显示上一次的结果」，且没有任何报错——所以口径必须
    只有 `useRacedFetch` 一份。要作废在飞的那一次，用它的 `cancel()`。

    ⚠ 只扫应用壳：`useRacedFetch` 住在 `app/`，而 `packages/*` 不许依赖 `app/`
    （web/CONTEXT.md §2 的四条铁律之一），包里够不到它。第三个包侧消费方出现
    时就该把它下沉成一个零依赖包，那时这条闸再放开扫描范围。
    """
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
    """时间与数字的格式化集中在一处，组件只调用。"""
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
    text = read(path)
    if path.suffix in STYLE:
        return [text]
    return [match.group("body") for match in STYLE_BLOCK.finditer(text)]


def check_no_hardcoded_colors() -> list[Violation]:
    """设计值一律来自 `@dt/tokens`，组件内不写硬编码色值。"""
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
    found = list(_components())
    for member in web_members():
        found.extend(iter_files(member / "src", STYLE))
    return found


CHECKS = (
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
