#!/usr/bin/env python3
"""校验配置默认值、环境分支、模板同步及 Compose 变量透传约束。"""

from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from _compose_config import compose_environments, fallback_shape, interpolations
from _config_defaults import dangerous_default_reasons

from _report import (
    ROOT,
    Violation,
    at,
    main,
    parse,
    python_sources,
    read,
    service_dirs,
)

LIB_ROOT = ROOT / "server" / "lib" / "src" / "lib"  # 共享基础库源码目录
COMPOSE = ROOT / "docker" / "compose.yml"  # Compose 编排配置文件
ROOT_ENV_EXAMPLE = ROOT / ".env.example"  # 兼容用根环境模板
ROOT_ENV_TEMPLATE = ROOT / ".env.template"  # 根环境变量主模板

SECRET_WORDS = re.compile(  # 凭据与密钥字段名匹配模式
    r"secret|password|passwd|token|_key$|^key$|credential"
)
# 环境标识字段名集合
ENV_NAMES = frozenset({"env", "environment", "stage", "profile", "mode"})
ENV_VALUES = frozenset(  # 环境取值字面量集合
    {"prod", "production", "dev", "development", "test", "staging"}
)
ENV_VARIABLE = re.compile(r"^\s*#?\s*([A-Z][A-Z0-9_]*)=")  # 模板变量行模式
CHINESE_COMMENT = re.compile(r"[\u4e00-\u9fff]")  # 中文说明字符匹配模式
FIXED_COMPOSE_FIELDS = frozenset(  # 不要求逐项透传的固定拓扑字段
    {
        "app_name",
        "app_role",
        "app_http_host",
        "app_http_port",
        "postgres_schema",
        "pki_dir",
    }
)


def _class_fields(
    tree: ast.Module,
) -> dict[str, list[tuple[str, ast.expr | None]]]:
    """按类名收集模块内的配置字段及其默认值表达式。

    Args: tree。
    """
    classes: dict[str, list[tuple[str, ast.expr | None]]] = {}
    for node in tree.body:
        if not isinstance(node, ast.ClassDef):
            continue
        classes[node.name] = [
            (item.target.id, item.value)
            for item in node.body
            if isinstance(item, ast.AnnAssign)
            and isinstance(item.target, ast.Name)
        ]
    return classes


_COUNTING = frozenset({"int", "float", "bool"})  # 非凭据计量类型集合


def _numeric_fields(tree: ast.Module) -> set[tuple[str, str]]:
    """收集标注为计量类型的字段标识。

    Args: tree。
    """
    found: set[tuple[str, str]] = set()
    for node in tree.body:
        if not isinstance(node, ast.ClassDef):
            continue
        for item in node.body:
            if not isinstance(item, ast.AnnAssign):
                continue
            if not isinstance(item.target, ast.Name):
                continue
            if _annotation_name(item.annotation) in _COUNTING:
                found.add((node.name, item.target.id))
    return found


def _annotation_name(node: ast.expr) -> str:
    """提取类型标注的主名称，无法识别时返回空串。

    Args: node。
    """
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        return _annotation_name(node.left)
    return ""


def _base_names(tree: ast.Module, name: str) -> list[str]:
    """获取指定类的直接基类名称列表。

    Args: tree, name。
    """
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name == name:
            return [b.id for b in node.bases if isinstance(b, ast.Name)]
    return []


def _has_string_default(value: ast.expr | None) -> bool:
    """判断配置字段表达式是否指定了非空默认值。

    Args: value。
    """
    if value is None:
        return False
    if isinstance(value, ast.Constant):
        return value.value is not None
    if isinstance(value, ast.Call):
        named = {keyword.arg for keyword in value.keywords}
        return bool(value.args) or bool(named & {"default", "default_factory"})
    return True


def check_secrets_have_no_default() -> list[Violation]:
    """校验密钥类配置字段未设置默认值。"""
    found: list[Violation] = []
    for path in python_sources():
        if not (path.name.endswith("settings.py") or path.name == "base.py"):
            continue
        tree = parse(path)
        if tree is None:
            continue
        counting = _numeric_fields(tree)
        for owner, fields in _class_fields(tree).items():
            for name, value in fields:
                if not SECRET_WORDS.search(name):
                    continue
                if (owner, name) in counting:
                    continue
                if _has_string_default(value):
                    found.append(
                        Violation(
                            "密钥类配置不许有默认值",
                            at(path),
                            f"{name}；弱默认的密钥等于没有密钥",
                        )
                    )
    return found


def _compares_environment(node: ast.Compare) -> bool:
    """判断比较表达式是否按环境标识字面量分支。

    Args: node。
    """
    left = node.left
    name = ""
    if isinstance(left, ast.Attribute):
        name = left.attr
    elif isinstance(left, ast.Name):
        name = left.id
    if name.lower().removeprefix("_") not in ENV_NAMES:
        return False
    return any(
        isinstance(other, ast.Constant)
        and isinstance(other.value, str)
        and other.value.lower() in ENV_VALUES
        for other in node.comparators
    )


def check_no_environment_branch() -> list[Violation]:
    """校验源码未按环境名称切换行为分支。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        found.extend(
            Violation(
                "禁止按环境分支",
                at(path, node.lineno),
                "生产跑的那条分支从未被测试过；用取值差异表达",
            )
            for node in ast.walk(tree)
            if isinstance(node, ast.Compare) and _compares_environment(node)
        )
    return found


def check_no_dangerous_defaults() -> list[Violation]:
    """校验配置与代码中不存在危险默认值。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        found.extend(
            Violation("危险的默认值", at(path), reason)
            for reason in dangerous_default_reasons(tree)
        )
    return found


def _settings_fields(path: Path) -> tuple[str, list[str]] | None:
    """提取配置文件的环境变量前缀与全部配置字段名。

    Args: path。
    """
    if not path.is_file():
        return None
    tree = parse(path)
    if tree is None:
        return None
    classes, bases = _settings_classes()
    classes.update(_class_fields(tree))
    bases.update(_class_bases(tree))
    return _env_prefix(tree), sorted(
        _inherited_fields("Settings", classes, bases)
    )


def _class_bases(tree: ast.Module) -> dict[str, list[str]]:
    """收集模块内所有类与其直接基类名称的映射。

    Args: tree。
    """
    return {
        node.name: _base_names(tree, node.name)
        for node in tree.body
        if isinstance(node, ast.ClassDef)
    }


def _settings_classes() -> (
    tuple[dict[str, list[tuple[str, ast.expr | None]]], dict[str, list[str]]]
):
    """汇总共享基础库内的配置类字段与继承关系。"""
    classes: dict[str, list[tuple[str, ast.expr | None]]] = {}
    bases: dict[str, list[str]] = {}
    for path in sorted(LIB_ROOT.rglob("*.py")):
        tree = parse(path)
        if tree is not None:
            classes.update(_class_fields(tree))
            bases.update(_class_bases(tree))
    return classes, bases


def _inherited_fields(
    name: str,
    classes: dict[str, list[tuple[str, ast.expr | None]]],
    bases: dict[str, list[str]],
    visited: frozenset[str] = frozenset(),
) -> set[str]:
    """收集指定类及其基类声明的全部字段名。

    Args: name, classes, bases, visited。
    """
    if name in visited:
        return set()
    names = {field for field, _ in classes.get(name, [])}
    for base in bases.get(name, []):
        names.update(_inherited_fields(base, classes, bases, visited | {name}))
    return names


def _env_prefix(tree: ast.Module) -> str:
    """提取配置类声明的环境变量前缀。

    Args: tree。
    """
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.keyword)
            and node.arg == "env_prefix"
            and isinstance(node.value, ast.Constant)
        ):
            return str(node.value.value)
    return ""


def check_env_example_lists_every_variable() -> list[Violation]:
    """校验各服务 .env.example 列全对应配置变量。"""
    found: list[Violation] = []
    for scope in _settings_scopes():
        resolved = _settings_fields(scope.path)
        template = scope.template
        if resolved is None or not template.is_file():
            continue
        prefix, names = resolved
        documented = _template_variables(template)
        for name in names:
            variable = f"{prefix}{name}".upper()
            if variable not in documented:
                found.append(
                    Violation(
                        ".env.example 必须列出全部变量",
                        at(template),
                        variable,
                    )
                )
    return found


def compose_variables() -> dict[str, set[str]]:
    """收集 Compose 中引用的变量及其回退形态。"""
    if not COMPOSE.is_file():
        return {}
    found: dict[str, set[str]] = {}
    for item in interpolations(read(COMPOSE)):
        found.setdefault(item.name, set()).add(fallback_shape(item.fallback))
    return found


def check_fallback_chains_are_uniform() -> list[Violation]:
    """校验共享配置变量在各处引用中的回退链保持一致。"""
    return [
        Violation(
            "共享配置的回退链必须一致",
            at(COMPOSE),
            f"{name} 写了 {len(shapes)} 种回退：{sorted(shapes)}",
        )
        for name, shapes in compose_variables().items()
        if len(shapes) > 1
    ]


def check_compose_variables_are_documented() -> list[Violation]:
    """校验 Compose 引用的每个变量均已登记在根模板。"""
    if not ROOT_ENV_TEMPLATE.is_file():
        return []
    documented = _template_variables(ROOT_ENV_TEMPLATE)
    return [
        Violation(
            "编排变量必须进根 .env.template",
            at(ROOT_ENV_TEMPLATE),
            name,
        )
        for name in sorted(compose_variables())
        if name not in documented
    ]


def _template_variables(path: Path) -> set[str]:
    """提取环境模板文件中声明的变量名集合。

    Args: path。
    """
    if not path.is_file():
        return set()
    return {
        match[1]
        for line in read(path).splitlines()
        if (match := ENV_VARIABLE.match(line)) is not None
    }


def check_root_template_lists_every_variable() -> list[Violation]:
    """校验根模板列全各服务的全部配置变量。"""
    documented = _template_variables(ROOT_ENV_TEMPLATE)
    found: list[Violation] = []
    for scope in _settings_scopes():
        resolved = _settings_fields(scope.path)
        if resolved is None:
            continue
        prefix, names = resolved
        found.extend(
            Violation(
                "根 .env.template 必须列出全部配置",
                at(ROOT_ENV_TEMPLATE),
                variable,
            )
            for name in names
            if (variable := f"{prefix}{name}".upper()) not in documented
        )
    return found


def check_root_template_comments() -> list[Violation]:
    """校验根模板中每个变量前一行均附有中文说明。"""
    if not ROOT_ENV_TEMPLATE.is_file():
        return []
    lines = read(ROOT_ENV_TEMPLATE).splitlines()
    found: list[Violation] = []
    for number, line in enumerate(lines):
        match = ENV_VARIABLE.match(line)
        if match is None:
            continue
        previous = lines[number - 1].strip() if number else ""
        has_comment = (
            previous.startswith("#")
            and ENV_VARIABLE.match(previous) is None
            and CHINESE_COMMENT.search(previous) is not None
        )
        if not has_comment:
            found.append(
                Violation(
                    "环境变量需要紧邻一行中文说明",
                    at(ROOT_ENV_TEMPLATE, number + 1),
                    match[1],
                )
            )
    return found


def check_root_templates_are_synchronized() -> list[Violation]:
    """校验根 .env.example 与 .env.template 内容完全一致。"""
    missing = [
        Violation("根环境变量模板必须存在", at(path), path.name)
        for path in (ROOT_ENV_TEMPLATE, ROOT_ENV_EXAMPLE)
        if not path.is_file()
    ]
    if missing:
        return missing
    if read(ROOT_ENV_TEMPLATE) == read(ROOT_ENV_EXAMPLE):
        return []
    return [
        Violation(
            "根环境变量模板必须同步", at(ROOT_ENV_EXAMPLE), ".env.template"
        )
    ]


def _runtime_units(service: Path) -> tuple[str, ...]:
    """返回指定服务对应的 Compose 运行单元名称。

    Args: service。
    """
    if service.name == "platform-server":
        return "platform-server", "platform-worker", "platform-publisher"
    return (service.name,)


@dataclass(frozen=True)
class _SettingsScope:
    """描述单个配置模块的源码路径、模板路径与运行单元。"""

    path: Path
    template: Path
    units: tuple[str, ...]


def _settings_scopes() -> Iterator[_SettingsScope]:
    """枚举仓库内需要校验的全部配置模块作用域。"""
    for service in service_dirs():
        if service.name == "ai-server":
            yield from _ai_settings_scopes(service)
        else:
            for path in sorted((service / "src").rglob("settings.py")):
                yield _SettingsScope(
                    path, service / ".env.example", _runtime_units(service)
                )


def _ai_settings_scopes(service: Path) -> Iterator[_SettingsScope]:
    """枚举 ai-server 目录下各子模块的配置作用域。

    Args: service。
    """
    src = service / "src"
    yield _SettingsScope(
        src / "ai_server" / "settings.py",
        service / ".env.example",
        ("ai-server",),
    )
    yield _SettingsScope(
        src / "ai_assistant" / "settings.py",
        service / "assistant" / ".env.example",
        ("ai-server",),
    )
    yield _SettingsScope(
        src / "knowledge_server" / "settings.py",
        service / "knowledge" / ".env.example",
        ("ai-server", "ai-worker"),
    )


def check_compose_passes_every_setting() -> list[Violation]:
    """校验各运行单元均已透传全部可调配置变量。"""
    environments = compose_environments(read(COMPOSE))
    found: list[Violation] = []
    for scope in _settings_scopes():
        resolved = _settings_fields(scope.path)
        if resolved is None:
            continue
        prefix, names = resolved
        for unit in scope.units:
            entries = environments.get(unit, {})
            for name in names:
                if name in FIXED_COMPOSE_FIELDS:
                    continue
                variable = f"{prefix}{name}".upper()
                value = entries.get(variable)
                if value is None or (value and not list(interpolations(value))):
                    found.append(
                        Violation(
                            f"{unit} 必须透传可调配置",
                            at(COMPOSE),
                            variable,
                        )
                    )
    return found


def check_migration_credentials_are_isolated() -> list[Violation]:
    """校验迁移凭据仅注入迁移作业且回退至应用数据库账号。"""
    found: list[Violation] = []
    for service, entries in compose_environments(read(COMPOSE)).items():
        if service == "database-migrate":
            continue
        for value in entries.values():
            found.extend(
                Violation(
                    "迁移配置只能注入 database-migrate", at(COMPOSE), item.name
                )
                for item in interpolations(value)
                if item.name.startswith("MIGRATION_")
            )
    shapes = compose_variables()
    for suffix in ("USER", "PASSWORD"):
        pg_var = f"MIGRATION_POSTGRES_{suffix}"
        db_var = f"MIGRATION_DB_{suffix}"
        pg_only = fallback_shape(f":-${{POSTGRES_{suffix}:?必填}}")
        db_chain = fallback_shape(
            f":-${{DB_{suffix}:-${{POSTGRES_{suffix}:?必填}}}}"
        )
        full_chain = fallback_shape(
            f":-${{MIGRATION_POSTGRES_{suffix}:-"
            f"${{DB_{suffix}:-${{POSTGRES_{suffix}:?必填}}}}}}"
        )
        if pg_var in shapes and not shapes[pg_var].issubset(
            {pg_only, db_chain}
        ):
            found.append(
                Violation("迁移账号必须回退普通数据库账号", at(COMPOSE), pg_var)
            )
        if db_var in shapes and not shapes[db_var].issubset(
            {db_chain, full_chain}
        ):
            found.append(
                Violation("迁移账号必须回退普通数据库账号", at(COMPOSE), db_var)
            )
    return found


CHECKS = (  # 本门禁启用的全部检查项
    check_secrets_have_no_default,
    check_no_environment_branch,
    check_no_dangerous_defaults,
    check_env_example_lists_every_variable,
    check_fallback_chains_are_uniform,
    check_compose_variables_are_documented,
    check_root_template_lists_every_variable,
    check_root_template_comments,
    check_root_templates_are_synchronized,
    check_compose_passes_every_setting,
    check_migration_credentials_are_isolated,
)


if __name__ == "__main__":
    raise SystemExit(main("配置与密钥检查", CHECKS))
