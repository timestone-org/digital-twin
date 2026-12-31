#!/usr/bin/env python3
"""校验数据库迁移脚本的锁超时、扩展兼容、索引约束与回滚规范。"""

from __future__ import annotations

import ast
import re
from pathlib import Path

from _migration_routines import executed_sql
from _migration_sql import (
    created_sql_tables,
    non_concurrent_index_tables,
    one_step_sql,
    sql_text,
)

from _report import Violation, at, main, parse, read, service_artifact_dirs

# 设置 lock_timeout 的 SQL 匹配模式
LOCK_TIMEOUT = re.compile(r"SET\s+lock_timeout", re.IGNORECASE)
BACKFILL = re.compile(  # 禁止在迁移中执行的回填语句模式
    r"\bUPDATE\s+[\w\".]+\s+SET\b"
    r"|\bINSERT\s+INTO\s+[\w\".]+\s*(?:\([^)]*\))?\s*SELECT\b"
    r"|\bDELETE\s+FROM\b",
    re.IGNORECASE,
)
BACKFILL_ALLOWED: dict[tuple[str, str], str] = {  # 已登记的回填例外映射
    (
        "2026_08_12_2130-c63d4f2a80e1_guard_incomplete_batches.py",
        "downgrade",
    ): "只在回退时跑：小分片表里的 skipped 归回 pending，旧 CHECK 才建得起来",
}
ONE_STEP_CONSTRAINTS = (  # 禁止对存量表一步到位的约束创建接口
    "create_check_constraint",
    "create_foreign_key",
    "create_unique_constraint",
)
CONSTRAINT_ALLOWED: dict[str, str] = {  # 已登记的一步加约束例外映射
    "2026_08_24_1400-b8c34e19d70f_widen_binding_source_kind.py": (
        "已上线；绑定表当时很小"
    ),
    "2026_08_12_2130-c63d4f2a80e1_guard_incomplete_batches.py": (
        "已上线；分片表是小表"
    ),
    "2026_08_12_1830-b52e7d0c41a9_add_ac_startup_shards.py": (
        "已上线；约束列是同一次刚加的、批次表是小表"
    ),
    "2026_09_03_1000-a7e1c93b6d40_add_llm_provider_kind.py": (
        "已上线；供应商配置表只有几行"
    ),
    "2026_09_03_1010-c8f2b41d7e35_add_credential_provider_ref.py": (
        "已上线；凭据表只有几行，约束列是同一次刚加的全空列"
    ),
}
INDEX_ALLOWED: dict[str, str] = {  # 已登记的非并发建索引例外映射
    "2026_09_03_1100-d4a9c6b3f018_require_pgvector.py": (
        "已上线；首版升级装 pg_trgm 时补建索引，当时库尚空"
    ),
}
# 原生 ENUM 声明匹配模式
NATIVE_ENUM = re.compile(r"\bsa\.Enum\(|postgresql\.ENUM\(")
INDEX_ARGS = 2  # create_index 表名参数所需的最小位置参数数
MAX_IDENTIFIER = 63  # PostgreSQL 标识符最大字符长度
IDENTIFIER_SHAPE = re.compile(r"(?:ix|uq|ck|fk|pk)_[a-z0-9_]+")  # 对象名模式
WIDEN_TO = "Text"  # 允许原地加宽的目标类型名
WIDEN_FROM = ("String", "VARCHAR", "Unicode")  # 允许原地加宽的源类型名


def _versions(service: Path) -> list[Path]:
    """列出指定服务目录下的全部迁移版本脚本。

    Args: service。
    """
    directory = service / "migrations" / "versions"
    if not directory.is_dir():
        return []
    return sorted(path for path in directory.glob("*.py"))


def _all_versions() -> list[Path]:
    """汇总全部服务产物目录下的迁移版本脚本。"""
    found: list[Path] = []
    for service in service_artifact_dirs():
        found.extend(_versions(service))
    return found


def _function(tree: ast.Module, name: str) -> ast.FunctionDef | None:
    """查找模块中指定名称的顶层函数定义。

    Args: tree, name。
    """
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            return node
    return None


def _op_calls(node: ast.AST, name: str) -> list[ast.Call]:
    """收集节点子树中所有指定属性名的调用节点。

    Args: node, name。
    """
    found: list[ast.Call] = []
    for child in ast.walk(node):
        if not isinstance(child, ast.Call):
            continue
        target = child.func
        if isinstance(target, ast.Attribute) and target.attr == name:
            found.append(child)
    return found


def _scopes(tree: ast.Module) -> dict[int, str]:
    """建立子节点标识到其所属顶层函数名的映射。

    Args: tree。
    """
    found: dict[int, str] = {}
    for node in tree.body:
        if isinstance(node, ast.FunctionDef):
            for child in ast.walk(node):
                found[id(child)] = node.name
    return found


def _upgrade_has_lock_timeout(path: Path, tree: ast.Module) -> bool:
    """判断迁移升级流程是否设置了 lock_timeout。

    Args: path, tree。
    """
    for function in _upgrade_scope(tree):
        for call in _op_calls(function, "execute"):
            text = sql_text(
                call.args[0] if call.args else None,
                resolve=lambda name: _literal(path, name),
            )
            if text is not None and LOCK_TIMEOUT.search(executed_sql(text)):
                return True
    return False


def check_upgrade_sets_lock_timeout() -> list[Violation]:
    """校验所有迁移的升级流程均设置 lock_timeout。"""
    found: list[Violation] = []
    for path in _all_versions():
        tree = parse(path)
        if tree is None or _upgrade_has_lock_timeout(path, tree):
            continue
        found.append(
            Violation(
                "迁移开头必须设 lock_timeout",
                at(path),
                "op.execute(\"SET lock_timeout = '3s'\")",
            )
        )
    return found


def check_no_backfill_in_migration() -> list[Violation]:
    """校验迁移脚本未包含未豁免的数据回填操作。"""
    found: list[Violation] = []
    for path in _all_versions():
        tree = parse(path)
        if tree is None:
            continue
        scopes = _scopes(tree)
        for call in _op_calls(tree, "execute"):
            text = sql_text(call.args[0] if call.args else None)
            if text is None or not BACKFILL.search(executed_sql(text)):
                continue
            if (path.name, scopes.get(id(call), "")) not in BACKFILL_ALLOWED:
                found.append(
                    Violation(
                        "迁移里禁止回填数据",
                        at(path, call.lineno),
                        "走 worker 的批处理任务，分批提交、可中断、可重入",
                    )
                )
        found.extend(
            Violation(
                "迁移里禁止回填数据",
                at(path, call.lineno),
                "bulk_insert 属于数据而非结构",
            )
            for call in _op_calls(tree, "bulk_insert")
        )
    return found


def _type_name(node: ast.expr | None) -> str | None:
    """提取类型构造调用表达式对应的类型名称。

    Args: node。
    """
    if not isinstance(node, ast.Call):
        return None
    target = node.func
    if isinstance(target, ast.Attribute):
        return target.attr
    if isinstance(target, ast.Name):
        return target.id
    return None


def _retypes(call: ast.Call, *, to: str, sources: tuple[str, ...]) -> bool:
    """判断列修改调用是否从指定源类型集合变更为目标类型。

    Args: call, to, sources。
    """
    given = {keyword.arg: keyword.value for keyword in call.keywords}
    if _type_name(given.get("type_")) != to:
        return False
    return _type_name(given.get("existing_type")) in sources


def check_no_rename_or_retype() -> list[Violation]:
    """校验迁移脚本未改列名且未执行非允许范围的原地改类型。"""
    found: list[Violation] = []
    for path in _all_versions():
        tree = parse(path)
        if tree is None:
            continue
        forward = _function(tree, "upgrade")
        backward = _function(tree, "downgrade")
        widening = _op_calls(forward, "alter_column") if forward else []
        mirroring = _op_calls(backward, "alter_column") if backward else []
        for call in _op_calls(tree, "alter_column"):
            named = {keyword.arg for keyword in call.keywords}
            if "new_column_name" in named:
                found.append(
                    Violation(
                        "禁止改列名",
                        at(path, call.lineno),
                        "走「加新列 → 双写 → 回填 → 切读 → 删旧列」四次发布",
                    )
                )
            if "type_" not in named:
                continue
            allowed = (
                call in widening
                and _retypes(call, to=WIDEN_TO, sources=WIDEN_FROM)
            ) or (
                call in mirroring
                and any(
                    _retypes(call, to=one, sources=(WIDEN_TO,))
                    for one in WIDEN_FROM
                )
            )
            if not allowed:
                found.append(
                    Violation(
                        "禁止原地改类型",
                        at(path, call.lineno),
                        "同改名：加新列再切读（只有加宽到 text 例外）",
                    )
                )
    return found


def check_no_native_enum() -> list[Violation]:
    """校验迁移脚本未使用数据库原生 ENUM 类型。"""
    found: list[Violation] = []
    for path in _all_versions():
        for number, line in enumerate(read(path).splitlines(), start=1):
            if NATIVE_ENUM.search(line):
                found.append(
                    Violation(
                        "禁止原生 ENUM",
                        at(path, number),
                        "改序会静默改变全部已存数据的含义",
                    )
                )
    return found


def check_timestamps_carry_timezone() -> list[Violation]:
    """校验迁移脚本中的时间列均显式启用时区。"""
    found: list[Violation] = []
    for path in _all_versions():
        tree = parse(path)
        if tree is None:
            continue
        for call in _op_calls(tree, "DateTime"):
            timezone = [
                keyword
                for keyword in call.keywords
                if keyword.arg == "timezone"
            ]
            if timezone and _is_true(timezone[0].value):
                continue
            found.append(
                Violation(
                    "时刻必须是 timestamptz",
                    at(path, call.lineno),
                    "sa.DateTime(timezone=True)",
                )
            )
    return found


def _is_true(value: ast.expr) -> bool:
    """判断表达式节点是否为布尔常量 True。

    Args: value。
    """
    return isinstance(value, ast.Constant) and value.value is True


def _index_table_arg(path: Path, call: ast.Call) -> str | None:
    """提取索引创建调用所指向的目标表名。

    Args: path, call。
    """
    if len(call.args) >= INDEX_ARGS:
        return _table_of(path, call.args[1])
    for keyword in call.keywords:
        if keyword.arg == "table_name":
            return _table_of(path, keyword.value)
    return None


def _index_violations(
    path: Path, function: ast.FunctionDef, fresh: set[str]
) -> list[Violation]:
    """收集函数内对存量表执行非并发建索引的违规项。

    Args: path, function, fresh。
    """
    found: list[Violation] = []
    for call in _op_calls(function, "create_index"):
        table = _index_table_arg(path, call)
        concurrent = any(
            keyword.arg == "postgresql_concurrently" and _is_true(keyword.value)
            for keyword in call.keywords
        )
        if table is None or table in fresh or concurrent:
            continue
        found.append(
            Violation(
                "给存量表加索引必须 CONCURRENTLY",
                at(path, call.lineno),
                f"{table}；并配 autocommit_block()",
            )
        )
    for call in _op_calls(function, "execute"):
        text = sql_text(
            call.args[0] if call.args else None,
            resolve=lambda name: _literal(path, name),
        )
        if text is None:
            continue
        found.extend(
            Violation(
                "给存量表加索引必须 CONCURRENTLY",
                at(path, call.lineno),
                f"{table}；并配 autocommit_block()",
            )
            for table in non_concurrent_index_tables(executed_sql(text), fresh)
        )
    return found


def check_index_on_existing_table_is_concurrent() -> list[Violation]:
    """校验对存量表创建的索引均采用并发模式。"""
    found: list[Violation] = []
    for path in _all_versions():
        tree = parse(path)
        if tree is None or path.name in INDEX_ALLOWED:
            continue
        scope = _upgrade_scope(tree)
        fresh = _fresh_tables(path, scope)
        for function in scope:
            found.extend(_index_violations(path, function, fresh))
    return found


def _upgrade_scope(tree: ast.Module) -> list[ast.FunctionDef]:
    """收集升级入口及其可到达的同文件辅助函数。

    Args: tree。
    """
    functions = {
        node.name: node
        for node in tree.body
        if isinstance(node, ast.FunctionDef)
    }
    pending = ["upgrade"]
    reached: dict[str, ast.FunctionDef] = {}
    while pending:
        name = pending.pop()
        function = functions.get(name)
        if function is None or name in reached or name == "downgrade":
            continue
        reached[name] = function
        pending.extend(
            child.func.id
            for child in ast.walk(function)
            if isinstance(child, ast.Call) and isinstance(child.func, ast.Name)
        )
    return list(reached.values())


def _table_of(path: Path, node: ast.expr | None) -> str | None:
    """解析表名实参对应的表名字符串。

    Args: path, node。
    """
    if isinstance(node, ast.Constant):
        return str(node.value)
    if isinstance(node, ast.Name):
        return _literal(path, node.id)
    return None


def _fresh_tables(path: Path, scope: list[ast.FunctionDef]) -> set[str]:
    """收集本次升级作用域内新建的表名集合。

    Args: path, scope。
    """
    names: set[str] = set()
    for function in scope:
        for call in _op_calls(function, "create_table"):
            table = _table_of(path, call.args[0] if call.args else None)
            if table is not None:
                names.add(table)
        for call in _op_calls(function, "execute"):
            text = sql_text(
                call.args[0] if call.args else None,
                resolve=lambda name: _literal(path, name),
            )
            if text is not None:
                names.update(created_sql_tables(executed_sql(text)))
    return names


def _one_step_op(path: Path, call: ast.Call, fresh: set[str]) -> bool:
    """判断约束创建调用是否直接对存量表一步生效。

    Args: path, call, fresh。
    """
    table = _table_of(path, call.args[1] if len(call.args) > 1 else None)
    if table in fresh:
        return False
    return not any(
        keyword.arg == "postgresql_not_valid" and _is_true(keyword.value)
        for keyword in call.keywords
    )


def check_constraint_on_existing_table() -> list[Violation]:
    """校验对存量表新增约束遵循分步生效规则。"""
    found: list[Violation] = []
    for path in _all_versions():
        tree = parse(path)
        if tree is None or path.name in CONSTRAINT_ALLOWED:
            continue
        scope = _upgrade_scope(tree)
        fresh = _fresh_tables(path, scope)
        for function in scope:
            calls = [
                call
                for name in ONE_STEP_CONSTRAINTS
                for call in _op_calls(function, name)
                if _one_step_op(path, call, fresh)
            ]
            calls.extend(
                call
                for call in _op_calls(function, "execute")
                if one_step_sql(
                    sql_text(call.args[0] if call.args else None) or "",
                    fresh,
                )
            )
            found.extend(
                Violation(
                    "存量表加约束必须分两步",
                    at(path, call.lineno),
                    "ADD … NOT VALID 再 VALIDATE；唯一约束先建唯一索引再 "
                    "USING INDEX",
                )
                for call in calls
            )
    return found


def check_downgrade_is_honest() -> list[Violation]:
    """校验每个迁移脚本均包含非空 downgrade 函数。"""
    found: list[Violation] = []
    for path in _all_versions():
        tree = parse(path)
        if tree is None:
            continue
        downgrade = _function(tree, "downgrade")
        if downgrade is None:
            found.append(Violation("迁移必须有 downgrade", at(path), "缺函数"))
            continue
        body = [
            node
            for node in downgrade.body
            if not isinstance(node, ast.Pass) and not _is_docstring(node)
        ]
        if not body:
            found.append(
                Violation(
                    "downgrade 不许是空实现",
                    at(path, downgrade.lineno),
                    "不可逆就显式 raise 并写明原因",
                )
            )
    return found


def _is_docstring(node: ast.stmt) -> bool:
    """判断语句节点是否为常量表达式文档字符串。

    Args: node。
    """
    return isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)


def check_single_head_per_service() -> list[Violation]:
    """校验每个服务的迁移版本链均保持单头。"""
    found: list[Violation] = []
    for service in service_artifact_dirs():
        versions = _versions(service)
        if not versions:
            continue
        revisions = {
            revision
            for path in versions
            if (revision := _revision(path)) is not None
        }
        parents = {_down_revision(path) for path in versions}
        heads = sorted(revisions - parents)
        if len(heads) > 1:
            found.append(
                Violation(
                    "迁移链必须单头",
                    at(service / "migrations" / "versions"),
                    f"{len(heads)} 个头：{heads}",
                )
            )
    return found


def check_identifiers_fit_postgres() -> list[Violation]:
    """校验迁移中声明的数据库对象标识符未超出长度上限。"""
    found: list[Violation] = []
    for path in _all_versions():
        tree = parse(path)
        if tree is None:
            continue
        for node in ast.walk(tree):
            if not isinstance(node, ast.Constant):
                continue
            value = node.value
            if not isinstance(value, str) or len(value) <= MAX_IDENTIFIER:
                continue
            if not IDENTIFIER_SHAPE.fullmatch(value):
                continue
            found.append(
                Violation(
                    f"标识符不许超过 {MAX_IDENTIFIER} 字符",
                    at(path, node.lineno),
                    f"{value}（{len(value)} 字符）",
                )
            )
    return found


def _literal(path: Path, name: str) -> str | None:
    """读取模块顶层指定名称的常量字面量值。

    Args: path, name。
    """
    tree = parse(path)
    if tree is None:
        return None
    for node in tree.body:
        if not isinstance(node, ast.AnnAssign | ast.Assign):
            continue
        targets = (
            [node.target] if isinstance(node, ast.AnnAssign) else node.targets
        )
        if not any(
            isinstance(target, ast.Name) and target.id == name
            for target in targets
        ):
            continue
        if isinstance(node.value, ast.Constant):
            value = node.value.value
            return str(value) if value is not None else None
    return None


def _revision(path: Path) -> str | None:
    """读取迁移脚本声明的版本标识。

    Args: path。
    """
    return _literal(path, "revision")


def _down_revision(path: Path) -> str | None:
    """读取迁移脚本声明的前置版本标识。

    Args: path。
    """
    return _literal(path, "down_revision")


CHECKS = (  # 本门禁启用的全部检查项
    check_upgrade_sets_lock_timeout,
    check_no_backfill_in_migration,
    check_no_rename_or_retype,
    check_no_native_enum,
    check_timestamps_carry_timezone,
    check_index_on_existing_table_is_concurrent,
    check_constraint_on_existing_table,
    check_downgrade_is_honest,
    check_single_head_per_service,
    check_identifiers_fit_postgres,
)


if __name__ == "__main__":
    raise SystemExit(main("数据库迁移检查", CHECKS))
