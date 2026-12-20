#!/usr/bin/env python3
"""测试质量检查闸。

校验前后端测试用例的断言完整性、契约命名、跳过与预期失败标记、分层目录与文档说明。
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

from _report import (
    PY,
    Violation,
    at,
    functions,
    iter_files,
    main,
    parse,
    python_test_roots,
    read,
    web_tests,
)

# 测试名中禁止出现的来历词汇集合。
PROVENANCE_WORDS = frozenset(
    {"fix", "fixes", "fixed", "bug", "bugfix", "issue", "regression"}
)
PROVENANCE_TEXT = re.compile(r"回归|修复|复现|#\d+")  # 测试名来历文本匹配模式。
# 前端测试用例起始调用匹配模式。
TS_CASE = re.compile(r"(?<![.\w$])(?P<kind>it|test)(?P<each>\.each)?\s*(?=\()")
# 聚焦用例匹配模式。
TS_FOCUS = re.compile(r"\b(?:it|test|describe)\.only\s*\(")
# 跳过用例匹配模式。
TS_SKIP = re.compile(r"\b(?:it|test|describe)\.skip\s*\(|\bxit\s*\(")
BIG_SNAPSHOT = re.compile(r"toMatchSnapshot\s*\(\s*\)")  # 大颗粒快照调用模式。
# 延时等待匹配模式。
SLEEP_WAIT = re.compile(r"setTimeout\s*\(\s*(?:resolve|done)\b")
ASSERTIONS = ("expect(", "assert")  # 前端用例断言标识串。
# 合法测试分层目录名。
LAYERS = frozenset({"unit", "integration", "contract", "e2e"})


def _python_tests() -> list[Path]:
    """收集全部后端测试文件。"""
    found: list[Path] = []
    for root in python_test_roots():
        found.extend(iter_files(root, PY))
    return found


def _test_functions(
    tree: ast.Module,
) -> list[ast.FunctionDef | ast.AsyncFunctionDef]:
    """筛选模块中全部测试函数定义。

    Args: tree。
    """
    return [node for node in functions(tree) if node.name.startswith("test_")]


def check_python_tests_assert_something() -> list[Violation]:
    """检查后端测试函数是否包含至少一条断言。"""
    found: list[Violation] = []
    for path in _python_tests():
        tree = parse(path)
        if tree is None:
            continue
        for node in _test_functions(tree):
            if _has_assertion(node):
                continue
            found.append(
                Violation(
                    "测试必须有断言",
                    at(path, node.lineno),
                    node.name,
                )
            )
    return found


def _has_assertion(node: ast.AST) -> bool:
    """判断函数语法树内是否包含断言语句或断言调用。

    Args: node。
    """
    for child in ast.walk(node):
        if isinstance(child, ast.Assert):
            return True
        if isinstance(child, ast.Call):
            target = child.func
            name = (
                target.attr
                if isinstance(target, ast.Attribute)
                else getattr(target, "id", "")
            )
            if name in {"raises", "warns", "approx"} or name.startswith(
                "assert"
            ):
                return True
    return False


def check_test_names_state_a_contract() -> list[Violation]:
    """检查前后端测试用例名是否包含来历描述词汇。"""
    found: list[Violation] = []
    for path in _python_tests():
        tree = parse(path)
        if tree is None:
            continue
        for node in _test_functions(tree):
            words = set(node.name.lower().split("_"))
            if words & PROVENANCE_WORDS or PROVENANCE_TEXT.search(node.name):
                found.append(
                    Violation(
                        "测试名不写来历", at(path, node.lineno), node.name
                    )
                )
    found.extend(_ts_test_names())
    return found


def _ts_test_names() -> list[Violation]:
    """检查前端测试用例标题是否包含来历描述文本。"""
    found: list[Violation] = []
    title = re.compile(r"\b(?:it|test)\s*\(\s*['\"`](?P<name>[^'\"`]+)")
    for path in web_tests():
        for number, line in enumerate(read(path).splitlines(), start=1):
            match = title.search(line)
            if match is None:
                continue
            if PROVENANCE_TEXT.search(match.group("name")):
                found.append(
                    Violation(
                        "测试名不写来历",
                        at(path, number),
                        match.group("name")[:40],
                    )
                )
    return found


def check_no_skips_outside_conftest() -> list[Violation]:
    """检查非 conftest 的后端测试文件是否存在跳过标记。"""
    found: list[Violation] = []
    for path in _python_tests():
        if path.name == "conftest.py":
            continue
        for number, line in enumerate(read(path).splitlines(), start=1):
            if "pytest.skip" in line or "@pytest.mark.skip" in line:
                found.append(
                    Violation(
                        "测试里不许 skip",
                        at(path, number),
                        "环境能力缺失写在 conftest，其余一律修或删",
                    )
                )
    return found


def check_xfail_is_strict() -> list[Violation]:
    """检查预期失败标记是否显式启用严格模式。"""
    found: list[Violation] = []
    for path in _python_tests():
        text = read(path)
        for number, line in enumerate(text.splitlines(), start=1):
            if "xfail" in line and "strict=True" not in line:
                found.append(
                    Violation(
                        "xfail 必须 strict=True",
                        at(path, number),
                        line.strip()[:60],
                    )
                )
    return found


def check_python_tests_have_docstring() -> list[Violation]:
    """检查后端测试文件是否包含模块级说明文档。"""
    found: list[Violation] = []
    for path in _python_tests():
        if path.name == "__init__.py":
            continue
        tree = parse(path)
        if tree is None or ast.get_docstring(tree):
            continue
        found.append(
            Violation(
                "测试文件缺模块 docstring",
                at(path),
                "写清这个文件在守什么契约",
            )
        )
    return found


def check_python_tests_are_layered() -> list[Violation]:
    """检查后端测试文件是否位于标准分层目录内。"""
    found: list[Violation] = []
    for path in _python_tests():
        if path.name in {"conftest.py", "__init__.py"}:
            continue
        parts = set(path.parts)
        if not parts & LAYERS:
            found.append(
                Violation(
                    "测试必须放进分层目录",
                    at(path),
                    "tests/{unit,integration,contract,e2e}/",
                )
            )
    return found


def _balanced(text: str, start: int) -> int:
    """查找从起始左括号开始的配对右括号后一位索引。

    Args: text, start。
    """
    depth = 0
    quote = ""
    index = start
    while index < len(text):
        char = text[index]
        if quote:
            if char == "\\":
                index += 2
                continue
            if char == quote:
                quote = ""
        elif char in {"'", '"', "`"}:
            quote = char
        else:
            depth += char == "("
            depth -= char == ")"
            if depth == 0:
                return index + 1
        index += 1
    return -1


def _case_blocks(text: str) -> list[tuple[int, str]]:
    """切分文本中各前端测试用例的起始行号与正文。

    Args: text。
    """
    found: list[tuple[int, str]] = []
    for match in TS_CASE.finditer(text):
        cursor = text.index("(", match.end() - 1)
        if match.group("each"):
            cursor = _balanced(text, cursor)
            if cursor < 0 or text[cursor : cursor + 1] != "(":
                continue
        end = _balanced(text, cursor)
        if end < 0:
            continue
        line = text.count("\n", 0, match.start()) + 1
        found.append((line, text[cursor:end]))
    return found


def check_ts_tests_assert_something() -> list[Violation]:
    """检查前端测试用例体是否包含至少一条断言。"""
    found: list[Violation] = []
    for path in web_tests():
        text = read(path)
        for line, body in _case_blocks(text):
            if any(mark in body for mark in ASSERTIONS):
                continue
            found.append(
                Violation("测试必须有断言", at(path, line), body[:50].strip())
            )
    return found


def check_ts_test_hygiene() -> list[Violation]:
    """检查前端测试是否使用聚焦、跳过、大快照或延时等待写法。"""
    found: list[Violation] = []
    rules = (
        (TS_FOCUS, ".only 会让同文件其余用例静默不跑"),
        (TS_SKIP, "skip 掉的用例等于没有；修或删"),
        (BIG_SNAPSHOT, "大颗粒快照证明不了契约，用显式断言"),
        (SLEEP_WAIT, "用显式完成信号，不要靠 setTimeout 等"),
    )
    for path in web_tests():
        for number, line in enumerate(read(path).splitlines(), start=1):
            for pattern, reason in rules:
                if pattern.search(line):
                    found.append(
                        Violation("测试写法不合规", at(path, number), reason)
                    )
    return found


def check_the_case_splitter_survives_brackets_in_names() -> list[Violation]:
    """自检用例体切分逻辑能否正确处理标题内未配对括号。"""
    cases = (
        ("it('取值落在 [0, 1)', () => { expect(v).toBe(1) })", True),
        ("it('名字带一个 ( 括号', () => { expect(v).toBe(1) })", True),
        ("it('什么都不断言', () => { mount(Thing) })", False),
    )
    found: list[Violation] = []
    for source, wants_assertion in cases:
        blocks = _case_blocks(source)
        detected = bool(blocks) and any(
            mark in blocks[0][1] for mark in ASSERTIONS
        )
        if detected is not wants_assertion:
            found.append(
                Violation(
                    "用例体切分被名字里的括号带歪",
                    at(Path(__file__)),
                    source[:40],
                )
            )
    return found


def check_the_case_splitter_ignores_member_calls() -> list[Violation]:
    """自检用例体切分逻辑是否忽略同名成员调用并保留真用例识别。"""
    not_cases = (
        "const ok = PATTERN.test(name)",
        "if (new RegExp(x).test(source)) return",
        "suite.it(name)",
    )
    found: list[Violation] = [
        Violation("成员调用被误认成用例", at(Path(__file__)), source[:40])
        for source in not_cases
        if _case_blocks(source)
    ]
    if not _case_blocks("it('真用例', () => { expect(1).toBe(1) })"):
        found.append(
            Violation("挡过头了，真用例也认不出", at(Path(__file__)), "it(...)")
        )
    return found


CHECKS = (  # 本闸执行的全部检查项。
    check_python_tests_assert_something,
    check_test_names_state_a_contract,
    check_no_skips_outside_conftest,
    check_xfail_is_strict,
    check_python_tests_have_docstring,
    check_python_tests_are_layered,
    check_ts_tests_assert_something,
    check_ts_test_hygiene,
    check_the_case_splitter_survives_brackets_in_names,
    check_the_case_splitter_ignores_member_calls,
)


if __name__ == "__main__":
    raise SystemExit(main("测试质量检查", CHECKS))
