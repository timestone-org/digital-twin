#!/usr/bin/env python3
"""Python 命名规范检查闸。

校验布尔命名、时间量单位后缀、缩写使用、单字母变量与名字中的类型后缀。
"""

from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from pathlib import Path

from _report import (
    PY,
    Violation,
    at,
    iter_files,
    main,
    parse,
    python_sources,
    python_test_roots,
)

# 布尔变量允许的前缀。
BOOL_PREFIX = ("is_", "has_", "should_", "can_", "allow_", "use_", "require_")
# 布尔变量允许的后缀。
BOOL_SUFFIX = ("_enabled", "_disabled", "_available", "_required")

# 带时间语义的变量名匹配模式。
TIMED = re.compile(
    r"(?:^|_)(timeout|interval|ttl|delay|duration|period|deadline"
    r"|elapsed|lifetime|expiry|backoff|latency|grace)(?:_|$)"
)
UNIT_SUFFIX = re.compile(  # 时间单位后缀匹配模式。
    r"_(s|ms|us|ns|min|minutes|h|d|days|hours|seconds)$"
)

# 领域内允许的缩写集合。
ABBREVIATIONS = frozenset(
    {
        "cfg",
        "conf",
        "mgr",
        "svc",
        "res",
        "resp",
        "req",
        "val",
        "obj",
        "arr",
        "num",
        "tmp",
        "temp",
        "idx",
        "ctx",
        "btn",
        "el",
        "elem",
        "err",
        "impl",
        "calc",
        "proc",
        "attr",
        "pos",
        "cnt",
        "usr",
        "pwd",
    }
)
# 名称末尾的类型后缀匹配模式。
TYPE_IN_NAME = re.compile(r"_(list|dict|tuple|str|int|bool|float|arr|obj)$")
# 推导式节点类型集合。
COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
NUMERIC = ("int", "float")  # 数值类型名集合。
CONTRACT_NAMES = frozenset({"q"})  # 契约规定的合法单字母参数名。

# 按文件放行的上游接口固定布尔形参名。
UPSTREAM_BOOL_NAMES: dict[str, frozenset[str]] = {
    "apps/instance/runtime/sessions.py": frozenset({"external", "delete_subs"}),
    "server/services/platform-server/tests/unit/test_modeling_run_pool.py": (
        frozenset({"wait", "cancel_futures"})
    ),
}


def _upstream_allows(path: Path, name: str) -> bool:
    """判断指定文件中的布尔名称是否在放行名单中。

    Args: path, name。
    """
    return any(
        str(path).endswith(suffix) and name in names
        for suffix, names in UPSTREAM_BOOL_NAMES.items()
    )


def _all_python() -> list[Path]:
    """收集需执行命名检查的全部 Python 源码与测试文件。"""
    found = list(python_sources())
    for root in python_test_roots():
        found.extend(iter_files(root, PY))
    return found


def _bound_names(tree: ast.Module) -> Iterator[tuple[int, str]]:
    """产出模块中全部被绑定的变量、形参与异常别名。

    Args: tree。
    """
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            yield node.lineno, node.id
        elif isinstance(node, ast.arg):
            yield node.lineno, node.arg
        elif isinstance(node, ast.ExceptHandler) and node.name:
            yield node.lineno, node.name


def _comprehension_names(tree: ast.Module) -> set[str]:
    """收集模块内推导式声明的循环变量名。

    Args: tree。
    """
    names: set[str] = set()
    for node in ast.walk(tree):
        if not isinstance(node, COMPREHENSIONS):
            continue
        for generator in node.generators:
            for name in ast.walk(generator.target):
                if isinstance(name, ast.Name):
                    names.add(name.id)
    return names


def check_boolean_names() -> list[Violation]:
    """检查布尔标注名称是否符合前缀或后缀约定。"""
    found: list[Violation] = []
    for path in _all_python():
        tree = parse(path)
        if tree is None:
            continue
        for line, name in _annotated_bools(tree):
            bare = name.lstrip("_")
            if (
                bare.startswith(BOOL_PREFIX)
                or bare.endswith(BOOL_SUFFIX)
                or _upstream_allows(path, name)
            ):
                continue
            found.append(
                Violation(
                    "布尔要 is_/has_/should_ 前缀",
                    at(path, line),
                    name,
                )
            )
    return found


def _annotated_bools(tree: ast.Module) -> Iterator[tuple[int, str]]:
    """产出模块中标注为布尔类型的变量与形参名。

    Args: tree。
    """
    for node in ast.walk(tree):
        if isinstance(node, ast.AnnAssign) and _is_bool(node.annotation):
            if isinstance(node.target, ast.Name):
                yield node.lineno, node.target.id
        elif isinstance(node, ast.arg) and _is_bool(node.annotation):
            yield node.lineno, node.arg


def _is_bool(annotation: ast.expr | None) -> bool:
    """判断类型标注是否为布尔类型。

    Args: annotation。
    """
    return isinstance(annotation, ast.Name) and annotation.id == "bool"


def _numeric_names(tree: ast.Module) -> Iterator[tuple[int, str]]:
    """产出模块中具有数值语义的名称。

    Args: tree。
    """
    for node in ast.walk(tree):
        yield from _numeric_of(node)


def _numeric_of(node: ast.AST) -> Iterator[tuple[int, str]]:
    """提取单个节点上标注为数值或赋值为数字字面量的名称。

    Args: node。
    """
    if isinstance(node, ast.arg) and _is_numeric(node.annotation):
        yield node.lineno, node.arg
    elif isinstance(node, ast.AnnAssign) and _is_numeric(node.annotation):
        if isinstance(node.target, ast.Name):
            yield node.lineno, node.target.id
    elif isinstance(node, ast.Assign) and _is_number(node.value):
        yield from (
            (node.lineno, target.id)
            for target in node.targets
            if isinstance(target, ast.Name)
        )


def _is_numeric(annotation: ast.expr | None) -> bool:
    """判断类型标注是否包含数值类型。

    Args: annotation。
    """
    if isinstance(annotation, ast.Name):
        return annotation.id in NUMERIC
    if isinstance(annotation, ast.BinOp):
        return _is_numeric(annotation.left) or _is_numeric(annotation.right)
    return False


def _is_number(value: ast.expr | None) -> bool:
    """判断表达式是否为数字字面量。

    Args: value。
    """
    return isinstance(value, ast.Constant) and isinstance(
        value.value, int | float
    )


def check_units_in_names() -> list[Violation]:
    """检查带时间语义的数值名称是否包含单位后缀。"""
    found: list[Violation] = []
    for path in _all_python():
        tree = parse(path)
        if tree is None:
            continue
        for line, name in _numeric_names(tree):
            lowered = name.lower()
            if TIMED.search(lowered) and not UNIT_SUFFIX.search(lowered):
                found.append(
                    Violation(
                        "带单位的量要有单位后缀",
                        at(path, line),
                        f"{name}；写成 {name}_s / {name}_ms",
                    )
                )
    return found


def check_no_abbreviations() -> list[Violation]:
    """检查绑定名称是否使用允许名单之外的缩写。"""
    found: list[Violation] = []
    for path in _all_python():
        tree = parse(path)
        if tree is None:
            continue
        for line, name in _bound_names(tree):
            if name.lstrip("_").lower() in ABBREVIATIONS:
                found.append(Violation("不用缩写", at(path, line), name))
    return found


def check_no_single_letter_names() -> list[Violation]:
    """检查是否存在推导式与契约约定之外的单字母变量名。"""
    found: list[Violation] = []
    for path in _all_python():
        tree = parse(path)
        if tree is None:
            continue
        allowed = _comprehension_names(tree) | CONTRACT_NAMES
        for line, name in _bound_names(tree):
            if len(name) != 1 or not name.islower() or name in allowed:
                continue
            found.append(Violation("不用单字母变量", at(path, line), name))
    return found


def check_no_type_in_name() -> list[Violation]:
    """检查绑定名称是否包含冗余的类型后缀。"""
    found: list[Violation] = []
    for path in _all_python():
        tree = parse(path)
        if tree is None:
            continue
        for line, name in _bound_names(tree):
            if TYPE_IN_NAME.search(name.lower()):
                found.append(Violation("名字里不带类型", at(path, line), name))
    return found


CHECKS = (  # 本闸执行的全部检查项。
    check_boolean_names,
    check_units_in_names,
    check_no_abbreviations,
    check_no_single_letter_names,
    check_no_type_in_name,
)


if __name__ == "__main__":
    raise SystemExit(main("Python 命名检查", CHECKS))
