#!/usr/bin/env python3
"""校验源码与测试文件的注释规范及文件头说明完整性。"""

from __future__ import annotations

import re
from pathlib import Path

from _report import (
    PY,
    TS,
    Violation,
    at,
    comment_lines,
    iter_files,
    main,
    python_comments,
    python_prose,
    python_sources,
    python_test_roots,
    read,
    web_sources,
    web_tests,
)

CHANGE_HISTORY = re.compile(  # 变更史叙事词匹配模式
    r"改造前|改造后|重构前|重构后|原先|之前是|以前是|曾经|本轮新增"
    r"|旧实现|老实现|原实现|现在改成|后来改成|历史遗留|早期版本"
    r"|previously|used to be|formerly|refactored from|legacy behaviou?r"
)
AUTHOR_BLOCK = re.compile(  # 作者与日期头块匹配模式
    r"@author\b|@date\b|Author\s*[:：]|Email\s*[:：]|Created by"
    r"|LastUpdate|Last Modified|最后更新|创建日期|创建人|作者\s*[:：]"
)
BANNER = re.compile(r"^(?:#|//|\*)\s*[=\-*~#]{6,}")  # 装饰性大横幅匹配模式
JSDOC_TYPE = re.compile(r"@(?:param|returns?|type)\s+\{")  # JSDoc 类型标注模式
TS_IGNORE = re.compile(r"@ts-ignore\b")  # 禁止的 TS 忽略指令模式
TS_EXPECT = re.compile(r"@ts-expect-error(?P<rest>.*)")  # TS 预期报错指令模式
DEAD_CODE = re.compile(  # 注释掉的死代码特征模式
    r"^//\s*(const|let|var|function|import|export|return|await|if\s*\()\b"
)
FILEOVERVIEW = "@fileoverview"  # TS/Vue 文件头说明标记


def _python_files() -> list[Path]:
    """收集待检查的 Python 源码与测试文件。"""
    found = list(python_sources())
    for root in python_test_roots():
        found.extend(iter_files(root, PY))
    return found


def _ts_files() -> list[Path]:
    """收集待检查的 TS 与 Vue 源码及测试文件。"""
    return [*web_sources(), *web_tests()]


def _ts_comments() -> list[tuple[Path, int, str]]:
    """提取所有 TS/Vue 文件中的注释行。"""
    found: list[tuple[Path, int, str]] = []
    for path in _ts_files():
        found.extend((path, line, text) for line, text in comment_lines(path))
    return found


def _all_comments() -> list[tuple[Path, int, str]]:
    """汇总全部 Python 与 TS/Vue 文件中的注释行。"""
    found: list[tuple[Path, int, str]] = []
    for path in _python_files():
        found.extend((path, line, text) for line, text in python_comments(path))
    found.extend(_ts_comments())
    return found


def _all_prose() -> list[tuple[Path, int, str]]:
    """汇总全部注释与 Python 文档字符串。"""
    found: list[tuple[Path, int, str]] = []
    for path in _python_files():
        found.extend((path, line, text) for line, text in python_prose(path))
    found.extend(_ts_comments())
    return found


def check_no_change_history() -> list[Violation]:
    """校验注释与文档字符串不包含变更史叙事。"""
    return [
        Violation("禁止变更史注释", at(path, line), found.group(0))
        for path, line, text in _all_prose()
        if (found := CHANGE_HISTORY.search(text)) is not None
    ]


def check_no_author_block() -> list[Violation]:
    """校验源码不包含手工维护的作者与日期头块。"""
    found: list[Violation] = []
    for path, line, text in _all_comments():
        match = AUTHOR_BLOCK.search(text)
        if match is not None:
            found.append(
                Violation(
                    "禁止手工维护的作者/日期头块",
                    at(path, line),
                    match.group(0),
                )
            )
    return found


def check_no_banner() -> list[Violation]:
    """校验注释不包含装饰性分隔横幅。"""
    found: list[Violation] = []
    for path, line, text in _all_comments():
        if BANNER.match(text.strip()):
            found.append(
                Violation(
                    "禁止 ASCII 大横幅", at(path, line), text.strip()[:40]
                )
            )
    return found


def check_no_jsdoc_types() -> list[Violation]:
    """校验 TS 注释不重复书写 JSDoc 类型标注。"""
    found: list[Violation] = []
    for path, line, text in _ts_comments():
        match = JSDOC_TYPE.search(text)
        if match is not None:
            found.append(
                Violation(
                    "TS 不写 JSDoc 类型标注", at(path, line), match.group(0)
                )
            )
    return found


def check_ts_suppressions() -> list[Violation]:
    """校验 TS 未使用 @ts-ignore 且 @ts-expect-error 附带理由。"""
    found: list[Violation] = []
    for path, line, text in _ts_comments():
        if TS_IGNORE.search(text):
            found.append(
                Violation(
                    "禁止 @ts-ignore",
                    at(path, line),
                    "用 @ts-expect-error + 理由，它在错误消失后会自己报错",
                )
            )
        expect = TS_EXPECT.search(text)
        if expect is not None and not expect.group("rest").strip():
            found.append(
                Violation(
                    "@ts-expect-error 必须写理由",
                    at(path, line),
                    text.strip()[:40],
                )
            )
    return found


def check_no_commented_out_code() -> list[Violation]:
    """校验 TS 注释中不包含被注释掉的代码。"""
    found: list[Violation] = []
    for path, line, text in _ts_comments():
        if DEAD_CODE.match(text.strip()):
            found.append(
                Violation(
                    "禁止注释掉的死代码", at(path, line), text.strip()[:40]
                )
            )
    return found


def check_ts_files_have_fileoverview() -> list[Violation]:
    """校验非桶文件与非声明 TS/Vue 源文件包含文件头说明。"""
    found: list[Violation] = []
    for path in web_sources():
        if path.name == "index.ts" or path.name.endswith(".d.ts"):
            continue
        if FILEOVERVIEW not in read(path):
            found.append(
                Violation(
                    "TS/Vue 文件头缺 @fileoverview",
                    at(path),
                    "一到三行说清这个文件是什么",
                )
            )
    return found


def check_ts_tests_state_their_contract() -> list[Violation]:
    """校验 TS 测试文件包含说明所守契约的文件头注释。"""
    return [
        Violation(
            "测试文件头缺 @fileoverview",
            at(path),
            "写清这个文件在守什么契约",
        )
        for path in iter_files_of_tests()
        if FILEOVERVIEW not in read(path)
    ]


def iter_files_of_tests() -> list[Path]:
    """返回全部需要检查文件头的 TS 测试文件。"""
    return [path for path in web_tests() if path.suffix in TS]


CHECKS = (  # 本门禁启用的全部检查项
    check_no_change_history,
    check_no_author_block,
    check_no_banner,
    check_no_jsdoc_types,
    check_ts_suppressions,
    check_no_commented_out_code,
    check_ts_files_have_fileoverview,
    check_ts_tests_state_their_contract,
)


if __name__ == "__main__":
    raise SystemExit(main("注释规范检查", CHECKS))
