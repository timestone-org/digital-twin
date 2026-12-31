#!/usr/bin/env python3
"""前端样式与页面布局规范检查闸。

校验共享包样式隔离、全局样式入口与加载顺序、页面表格与宽度规范及高度约束。
"""

from __future__ import annotations

import re
from pathlib import Path

from _report import (
    ROOT,
    STYLE,
    TS,
    Violation,
    at,
    iter_files,
    main,
    read,
    strip_ts_comments,
    web_members,
)

WEB = ROOT / "web"  # 前端工作区根目录。
PACKAGES = WEB / "packages"  # 前端共享包根目录。
APP = WEB / "app"  # 前端应用壳根目录。
# 原子样式入口文件路径。
TAILWIND_ENTRY = APP / "src" / "styles" / "tailwind.css"

# 原子样式指令或依赖引用匹配模式。
TAILWIND_MARKER = re.compile(r"@tailwind\b|@apply\b|'tailwindcss'")
# 原子样式导入语句匹配模式。
TAILWIND_IMPORT = re.compile(r"""@import\s+['"]tailwindcss['"]""")
PAGE_WIDTH = re.compile(r"content-width|contentWidth")  # 页面限宽配置匹配模式。
# 浏览器原生弹窗调用匹配模式。
NATIVE_DIALOG = re.compile(r"\bwindow\.(confirm|alert)\s*\(")


def _sources(root: Path) -> list[Path]:
    """列出指定目录下的全部前端源码与脚本文件。

    Args: root。
    """
    return list(iter_files(root, TS | frozenset({".js"})))


def _packages() -> list[Path]:
    """列出前端工作区中的全部共享包目录。"""
    if not PACKAGES.is_dir():
        return []
    return sorted(path for path in PACKAGES.iterdir() if path.is_dir())


def check_packages_avoid_tailwind() -> list[Violation]:
    """检查共享包源码与清单中是否引用或依赖原子样式库。"""
    found: list[Violation] = []
    for package in _packages():
        found.extend(
            Violation(
                "packages/* 不许使用 Tailwind",
                at(path),
                "改用 scoped SCSS + var(--…)",
            )
            for path in _sources(package)
            if TAILWIND_MARKER.search(read(path))
        )
        manifest = package / "package.json"
        if manifest.is_file() and "tailwindcss" in read(manifest):
            found.append(
                Violation(
                    "packages/* 不许依赖 tailwindcss",
                    at(manifest),
                    "tailwindcss",
                )
            )
    return found


def _style_code(path: Path) -> str:
    """读取去除注释后的样式文件内容。

    Args: path。
    """
    return strip_ts_comments(read(path))


def check_tailwind_entry() -> list[Violation]:
    """检查原子样式入口文件位置、样式表格式与引入顺序。"""
    found = _entry_exists()
    for member in web_members():
        for path in iter_files(member / "src", STYLE):
            if path == TAILWIND_ENTRY:
                continue
            if path.suffix == ".css":
                found.append(
                    Violation(
                        "样式表只能是 .scss / .sass",
                        at(path),
                        "唯一例外是 Tailwind 入口",
                    )
                )
            elif TAILWIND_IMPORT.search(_style_code(path)):
                found.append(
                    Violation(
                        "Sass 里不许导入 tailwindcss",
                        at(path),
                        "会被 Sass 内联掉，工具类一个都不生成",
                    )
                )
    found.extend(_check_style_entry_order())
    return found


def _entry_exists() -> list[Violation]:
    """检查原子样式入口文件是否存在且包含标准导入声明。"""
    if not TAILWIND_ENTRY.is_file():
        return [
            Violation(
                "Tailwind 入口必须是 app/src/styles/tailwind.css",
                at(TAILWIND_ENTRY),
                "缺失",
            )
        ]
    if not TAILWIND_IMPORT.search(_style_code(TAILWIND_ENTRY)):
        return [
            Violation(
                "Tailwind 入口里必须有 @import 'tailwindcss'",
                at(TAILWIND_ENTRY),
                "没找到入口语句",
            )
        ]
    return []


def _check_style_entry_order() -> list[Violation]:
    """检查应用入口是否先导入原子样式入口再导入全局样式表。"""
    entry = APP / "src" / "main.ts"
    if not entry.is_file():
        return []
    text = read(entry)
    tailwind = text.find("styles/tailwind.css")
    sass = text.find("styles/index.scss")
    if tailwind == -1 or sass == -1 or tailwind < sass:
        return []
    return [
        Violation(
            "main.ts 必须先 import tailwind.css 再 import index.scss",
            at(entry),
            "顺序决定级联层先后",
        )
    ]


def check_pages_have_no_raw_table() -> list[Violation]:
    """检查应用页面组件中是否手写原生表格标签。"""
    return [
        Violation(
            "页面不许手写 <table>",
            at(path),
            "改用 @dt/ui 的 DtDataView / DtTable",
        )
        for path in _sources(APP / "src")
        if path.suffix == ".vue" and "<table" in read(path)
    ]


def check_pages_fill_width() -> list[Violation]:
    """检查页面是否禁用整页限宽与浏览器原生确认弹窗。"""
    found: list[Violation] = []
    for path in _sources(APP / "src"):
        text = read(path)
        if PAGE_WIDTH.search(text):
            found.append(
                Violation(
                    "页面不许收窄整页宽度",
                    at(path),
                    "去掉 content-width，行宽在页面自己的栅格里控制",
                )
            )
        if NATIVE_DIALOG.search(text):
            found.append(
                Violation(
                    "不许用原生 confirm / alert",
                    at(path),
                    "改用 useConfirm().ask() / useToast()",
                )
            )
    return found


def check_pages_own_their_height() -> list[Violation]:
    """检查使用应用外壳的页面是否显式占满并约束自身高度。"""
    found: list[Violation] = []
    for path in _sources(APP / "src" / "pages"):
        if path.name != "index.vue":
            continue
        text = read(path)
        if "<AppShell" not in text:
            continue
        if "h-full" not in text or "min-h-0" not in text:
            found.append(
                Violation(
                    "页面根节点必须 h-full + min-h-0",
                    at(path),
                    "main 不滚了，高度由页面自己吃满",
                )
            )
    return found


CHECKS = (  # 本闸执行的全部检查项。
    check_packages_avoid_tailwind,
    check_tailwind_entry,
    check_pages_have_no_raw_table,
    check_pages_fill_width,
    check_pages_own_their_height,
)


if __name__ == "__main__":
    raise SystemExit(main("前端样式与布局检查", CHECKS))
