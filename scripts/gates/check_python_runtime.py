#!/usr/bin/env python3
"""Python 运行期正确性检查闸。

校验任务引用保持、模块级可变状态、导入副作用、层级边界、事务提交与超时约束。
"""

from __future__ import annotations

import ast
from pathlib import Path

from _report import (
    Violation,
    at,
    functions,
    main,
    parse,
    python_sources,
)

# 可变容器字面量节点类型。
MUTABLE_LITERALS = (ast.List, ast.Dict, ast.Set, ast.ListComp, ast.DictComp)
MUTATORS = frozenset(  # 会原地修改容器状态的方法名。
    {"append", "extend", "insert", "pop", "remove", "clear", "update", "add"}
)
IMPORT_TIME_IO = frozenset(  # 禁止在模块顶层直接调用的外部资源函数。
    {
        "create_engine",
        "create_async_engine",
        "connect",
        "from_url",
        "Redis",
        "Thread",
        "start",
        "run",
    }
)
NEEDS_TIMEOUT = frozenset({"AsyncClient", "Client"})  # 需显式超时参数的客户端。


def _call_name(node: ast.Call) -> str:
    """提取调用表达式的目标名称。

    Args: node。
    """
    target = node.func
    if isinstance(target, ast.Attribute):
        return target.attr
    if isinstance(target, ast.Name):
        return target.id
    return ""


def check_create_task_keeps_reference() -> list[Violation]:
    """检查异步任务创建调用是否保存了返回的任务引用。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        for node in ast.walk(tree):
            if not isinstance(node, ast.Expr):
                continue
            call = node.value
            if isinstance(call, ast.Call) and _call_name(call) == "create_task":
                found.append(
                    Violation(
                        "create_task 必须保存强引用",
                        at(path, node.lineno),
                        "存进集合并 add_done_callback(集合.discard)",
                    )
                )
    return found


def _mutated_names(tree: ast.Module) -> set[str]:
    """收集模块内调用过原地修改方法的变量名。

    Args: tree。
    """
    names: set[str] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        target = node.func
        if (
            isinstance(target, ast.Attribute)
            and target.attr in MUTATORS
            and isinstance(target.value, ast.Name)
        ):
            names.add(target.value.id)
    return names


def check_no_module_level_mutable_state() -> list[Violation]:
    """检查模块顶层是否存在可变状态定义。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        mutated = _mutated_names(tree)
        for node in tree.body:
            found.extend(_module_state(path, node, mutated))
    return found


def _module_state(
    path: Path, node: ast.stmt, mutated: set[str]
) -> list[Violation]:
    """检查单个顶层语句是否定义了可变模块状态。

    Args: path, node, mutated。
    """
    if not isinstance(node, ast.Assign | ast.AnnAssign):
        return []
    value = node.value
    if value is None or not isinstance(value, MUTABLE_LITERALS):
        return []
    targets = node.targets if isinstance(node, ast.Assign) else [node.target]
    names = [
        target.id
        for target in targets
        if isinstance(target, ast.Name) and not target.id.startswith("__")
    ]
    risky = [name for name in names if not name.isupper() or name in mutated]
    if not risky:
        return []
    return [
        Violation(
            "禁止模块级可变状态",
            at(path, node.lineno),
            f"{', '.join(risky)}；共享状态走 Redis 或数据库",
        )
    ]


def check_no_import_time_side_effects() -> list[Violation]:
    """检查模块顶层是否包含外部连接、线程或运行类副作用调用。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        for node in tree.body:
            found.extend(_import_time_io(path, node))
    return found


def _import_time_io(path: Path, node: ast.stmt) -> list[Violation]:
    """检查单个顶层语句是否触发禁止的导入期外部调用。

    Args: path, node。
    """
    call: ast.Call | None = None
    if (isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)) or (
        isinstance(node, ast.Assign) and isinstance(node.value, ast.Call)
    ):
        call = node.value
    if call is None or _call_name(call) not in IMPORT_TIME_IO:
        return []
    return [
        Violation(
            "禁止 import 时的副作用",
            at(path, node.lineno),
            f"{_call_name(call)}()，挪进 lifespan 或组合根",
        )
    ]


def _layer_files(layer: str) -> list[Path]:
    """筛选位于指定分层目录下的全部 Python 源文件。

    Args: layer。
    """
    return [path for path in python_sources() if f"/{layer}/" in str(path)]


def check_api_does_not_touch_models() -> list[Violation]:
    """检查接口层文件是否直接导入模型层模块。"""
    found: list[Violation] = []
    for path in _layer_files("api"):
        tree = parse(path)
        if tree is None:
            continue
        for node in ast.walk(tree):
            if not isinstance(node, ast.ImportFrom) or not node.module:
                continue
            if ".models" in node.module or node.module.endswith("models"):
                found.append(
                    Violation(
                        "api/ 不许 import models/",
                        at(path, node.lineno),
                        f"{node.module}；转换在 services/ 边界完成",
                    )
                )
    return found


def check_transaction_boundary() -> list[Violation]:
    """检查数据访问层与接口层是否越权提交事务。"""
    found: list[Violation] = []
    for layer in ("crud", "api"):
        for path in _layer_files(layer):
            tree = parse(path)
            if tree is None:
                continue
            found.extend(_commits(path, tree, layer))
    return found


def _commits(path: Path, tree: ast.Module, layer: str) -> list[Violation]:
    """查找指定分层模块内的全部事务提交调用。

    Args: path, tree, layer。
    """
    found: list[Violation] = [
        Violation(
            f"{layer}/ 不许提交事务",
            at(path, node.lineno),
            "事务边界在 service 层；要拿 id 用 flush()",
        )
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and _call_name(node) == "commit"
    ]
    return found


def check_cross_process_calls_have_timeout() -> list[Violation]:
    """检查跨进程 HTTP 客户端构造调用是否显式设置超时参数。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = _call_name(node)
            if name not in NEEDS_TIMEOUT:
                continue
            if any(kw.arg == "timeout" for kw in node.keywords):
                continue
            found.append(
                Violation(
                    "跨进程调用必须带超时",
                    at(path, node.lineno),
                    f"{name}(...) 缺 timeout=",
                )
            )
    return found


def check_async_functions_have_no_prefix() -> list[Violation]:
    """检查异步函数名是否带有冗余的异步前缀。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        found.extend(
            Violation(
                "异步函数不加 async_ 前缀", at(path, node.lineno), node.name
            )
            for node in functions(tree)
            if isinstance(node, ast.AsyncFunctionDef)
            and node.name.startswith("async_")
        )
    return found


CHECKS = (  # 本闸执行的全部检查项。
    check_create_task_keeps_reference,
    check_no_module_level_mutable_state,
    check_no_import_time_side_effects,
    check_api_does_not_touch_models,
    check_transaction_boundary,
    check_cross_process_calls_have_timeout,
    check_async_functions_have_no_prefix,
)


if __name__ == "__main__":
    raise SystemExit(main("Python 运行期正确性检查", CHECKS))
