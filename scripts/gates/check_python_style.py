#!/usr/bin/env python3
"""Python 规模与压制指令检查闸。

校验函数、迁移函数、嵌套深度、类与模块长度，以及惰性导入和压制指令理由。
"""

from __future__ import annotations

import ast
import json
import re
from collections.abc import Mapping
from pathlib import Path

from _report import (
    PY,
    FuncDef,
    Violation,
    at,
    functions,
    iter_files,
    main,
    parse,
    python_comments,
    python_sources,
    python_test_roots,
    read,
    service_artifact_dirs,
)

MAX_FUNCTION_LINES = 80  # 普通函数行数上限。
MAX_ROUTE_LINES = 30  # 路由函数行数上限。
MAX_NESTING = 5  # 函数内允许的最大控制流嵌套层数。
MAX_CLASS_LINES = 600  # 类定义行数上限。
MAX_MODULE_LINES = 800  # 单模块文件行数上限。
# 存量迁移函数长度基线文件路径。
MIGRATION_LENGTH_BASELINE = Path(__file__).with_name(
    "migration-function-length-baseline.json"
)

HTTP_METHODS = frozenset(  # 路由装饰器方法名集合。
    {"get", "post", "put", "patch", "delete", "head", "options", "websocket"}
)
NESTED = (  # 计入嵌套深度的复合语句节点类型。
    ast.If,
    ast.For,
    ast.AsyncFor,
    ast.While,
    ast.With,
    ast.AsyncWith,
    ast.Try,
    ast.Match,
)

# 函数内导入的合法理由匹配模式。
LAZY_REASON = re.compile(r"启动开销|加载成本|lazy|重依赖")
# 各类静态检查与覆盖率压制指令匹配模式。
TYPE_IGNORE = re.compile(r"#\s*type:\s*ignore(?P<code>\[[^\]]+\])?(?P<rest>.*)")
NOQA = re.compile(r"#\s*noqa(?P<code>:\s*[A-Z]+[0-9]+)?(?P<rest>.*)")
PRAGMA = re.compile(r"#\s*pragma:\s*no cover(?P<rest>.*)")


def _all_python() -> list[Path]:
    """收集需执行规模与压制检查的全部 Python 文件。"""
    found = list(python_sources())
    for root in python_test_roots():
        found.extend(iter_files(root, PY))
    return found


def _is_route(node: FuncDef) -> bool:
    """判断函数定义是否带有路由装饰器。

    Args: node。
    """
    for decorator in node.decorator_list:
        call = decorator.func if isinstance(decorator, ast.Call) else decorator
        if isinstance(call, ast.Attribute) and call.attr in HTTP_METHODS:
            return True
    return False


def _span(node: ast.AST) -> int:
    """计算语法节点跨越的源码行数。

    Args: node。
    """
    start = getattr(node, "lineno", 0)
    end = getattr(node, "end_lineno", None) or start
    return int(end) - int(start) + 1


def _is_test_path(path: Path) -> bool:
    """判断路径是否位于测试目录下。

    Args: path。
    """
    return "tests" in Path(at(path)).parts


def check_function_length() -> list[Violation]:
    """检查非测试源码中的普通函数与路由函数是否超过行数上限。"""
    found: list[Violation] = []
    for path in python_sources():
        if _is_test_path(path):
            continue
        tree = parse(path)
        if tree is None:
            continue
        for node in functions(tree):
            limit = MAX_ROUTE_LINES if _is_route(node) else MAX_FUNCTION_LINES
            length = _span(node)
            if length > limit:
                found.append(
                    Violation(
                        f"函数不许超过 {limit} 行",
                        at(path, node.lineno),
                        f"{node.name} 有 {length} 行",
                    )
                )
    return found


def check_migration_function_length() -> list[Violation]:
    """检查各服务迁移文件内的函数长度是否符合上限或基线。"""
    baseline: dict[str, dict[str, int]] = json.loads(
        read(MIGRATION_LENGTH_BASELINE)
    )
    found: list[Violation] = []
    for service in service_artifact_dirs():
        for path in iter_files(service / "migrations", PY):
            limits = baseline.get(Path(at(path)).as_posix(), {})
            found.extend(_migration_length_violations(path, limits))
    return found


def _migration_length_violations(
    path: Path, limits: Mapping[str, int]
) -> list[Violation]:
    """检查单个迁移文件中的全部函数长度。

    Args: path, limits。
    """
    tree = parse(path)
    if tree is None:
        return [Violation("迁移文件无法解析", at(path), "修复 Python 语法")]
    remaining = dict(limits)
    found: list[Violation] = []
    for node in functions(tree):
        limit = MAX_FUNCTION_LINES
        if node in tree.body:
            limit = max(limit, remaining.pop(node.name, limit))
        length = _span(node)
        if length > limit:
            found.append(
                Violation(
                    "迁移函数长度超限",
                    at(path, node.lineno),
                    f"{node.name} 有 {length} 行，上限为 {limit} 行",
                )
            )
    return found


def _depth(node: ast.AST, current: int = 0) -> int:
    """计算语法节点内的最大控制流嵌套层数。

    Args: node, current。
    """
    deepest = current
    for child in ast.iter_child_nodes(node):
        if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef):
            continue
        step = 1 if isinstance(child, NESTED) else 0
        deepest = max(deepest, _depth(child, current + step))
    return deepest


def check_nesting_depth() -> list[Violation]:
    """检查函数控制流嵌套层数是否超过上限。"""
    found: list[Violation] = []
    for path in _all_python():
        tree = parse(path)
        if tree is None:
            continue
        for node in functions(tree):
            depth = _depth(node)
            if depth > MAX_NESTING:
                found.append(
                    Violation(
                        f"嵌套不许超过 {MAX_NESTING} 层",
                        at(path, node.lineno),
                        f"{node.name} 嵌套 {depth} 层",
                    )
                )
    return found


def check_class_and_module_length() -> list[Violation]:
    """检查类定义与模块文件是否超过行数上限。"""
    found: list[Violation] = []
    for path in _all_python():
        text = read(path)
        lines = len(text.splitlines())
        if lines > MAX_MODULE_LINES:
            found.append(
                Violation(
                    f"模块不许超过 {MAX_MODULE_LINES} 行",
                    at(path),
                    f"{lines} 行，该拆模块",
                )
            )
        tree = parse(path)
        if tree is None:
            continue
        found.extend(
            Violation(
                f"类不许超过 {MAX_CLASS_LINES} 行",
                at(path, node.lineno),
                f"{node.name} 有 {_span(node)} 行",
            )
            for node in ast.walk(tree)
            if isinstance(node, ast.ClassDef) and _span(node) > MAX_CLASS_LINES
        )
    return found


def check_no_function_level_import() -> list[Violation]:
    """检查函数内导入语句是否附带合法理由说明。"""
    found: list[Violation] = []
    for path in _all_python():
        tree = parse(path)
        if tree is None:
            continue
        lines = read(path).splitlines()
        for node in functions(tree):
            found.extend(_lazy_imports(path, node, lines))
    return found


def _lazy_imports(
    path: Path, node: FuncDef, lines: list[str]
) -> list[Violation]:
    """检查单个函数内缺少理由说明的导入语句。

    Args: path, node, lines。
    """
    found: list[Violation] = []
    for child in ast.walk(node):
        if not isinstance(child, ast.Import | ast.ImportFrom):
            continue
        window = "".join(lines[max(child.lineno - 2, 0) : child.lineno])
        if LAZY_REASON.search(window):
            continue
        found.append(
            Violation(
                "禁止在函数内 import",
                at(path, child.lineno),
                f"{node.name} 内的 import；环要靠下沉公共部分解，不靠惰性藏",
            )
        )
    return found


def check_suppressions_have_reasons() -> list[Violation]:
    """检查静态检查与覆盖率压制指令是否带错误码与理由。"""
    found: list[Violation] = []
    for path in _all_python():
        lines = read(path).splitlines()
        for number, line in python_comments(path):
            above = lines[number - 2] if number > 1 else ""
            if above.strip().startswith("#") and "理由" in above:
                continue
            found.extend(_suppression(path, number, line))
    return found


def _suppression(path: Path, number: int, line: str) -> list[Violation]:
    """检查单行注释中的压制指令格式与理由完整性。

    Args: path, number, line。
    """
    ignore = TYPE_IGNORE.search(line)
    if ignore is not None:
        if not ignore.group("code"):
            return [
                Violation(
                    "裸 type: ignore 一律打回",
                    at(path, number),
                    "写成 # type: ignore[错误码]  # 理由",
                )
            ]
        if not ignore.group("rest").strip().lstrip("#").strip():
            return [
                Violation(
                    "type: ignore 必须写理由",
                    at(path, number),
                    line.strip()[:60],
                )
            ]
    return [*_noqa(path, number, line), *_pragma(path, number, line)]


def _noqa(path: Path, number: int, line: str) -> list[Violation]:
    """检查单行注释中的 noqa 指令是否指定具体规则码。

    Args: path, number, line。
    """
    match = NOQA.search(line)
    if match is None or match.group("code"):
        return []
    return [
        Violation(
            "裸 noqa 一律打回",
            at(path, number),
            "写成 # noqa: 规则码",
        )
    ]


def _pragma(path: Path, number: int, line: str) -> list[Violation]:
    """检查单行注释中的 pragma 指令是否包含理由说明。

    Args: path, number, line。
    """
    match = PRAGMA.search(line)
    if match is None or match.group("rest").strip().lstrip("#").strip():
        return []
    return [
        Violation(
            "pragma: no cover 必须写理由",
            at(path, number),
            line.strip()[:60],
        )
    ]


CHECKS = (  # 本闸执行的全部检查项。
    check_function_length,
    check_migration_function_length,
    check_nesting_depth,
    check_class_and_module_length,
    check_no_function_level_import,
    check_suppressions_have_reasons,
)


if __name__ == "__main__":
    raise SystemExit(main("Python 规模与压制指令检查", CHECKS))
