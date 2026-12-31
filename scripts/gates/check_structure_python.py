#!/usr/bin/env python3
"""后端目录结构与依赖边界检查闸。

校验基础库纯洁性、分层依赖方向、服务隔离、迁移单模式边界与必备文档完整性。
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

from _report import (
    PY,
    ROOT,
    SERVER,
    Violation,
    at,
    iter_files,
    main,
    parse,
    read,
    service_artifact_dirs,
    service_dirs,
    strip_python_comments,
)

LIB_SRC = SERVER / "lib" / "src"  # 基础设施库源码目录。
DOMAIN = SERVER / "domain"  # 领域共享包根目录。

# 基础库中禁止出现的项目专属名词匹配模式。
PROJECT_NOUNS = re.compile(
    r"数字孪生|孪生|digitaltwin|大屏|看板|dashboard|opcua|点位|台账"
    r"|dataset|归档|报表|modeling|auth-server|platform-server"
    r"|助手|知识库|assistant|(?<!ac)knowledge",
    re.IGNORECASE,
)
# 服务根包下禁止出现的历史杂项目录名。
FORBIDDEN_SERVICE_PACKAGES = frozenset({"core", "config", "utils"})
# 领域包中禁止出现的持久化与接口框架标记。
PERSISTENCE_MARKERS = re.compile(
    r"\bDeclarativeBase\b|\bmapped_column\b|\bMapped\[|\bDepends\s*\(|\bAPIRouter\b"
)
# 每个服务目录必备的文档与配置清单文件。
REQUIRED_SERVICE_FILES = ("README.md", "CONTEXT.md", "pyproject.toml")
FEATURE_PATH_DEPTH = 4  # 功能模块内部导入路径的最小分段深度。


def _python(root: Path) -> list[Path]:
    """列出指定目录下的全部 Python 文件。

    Args: root。
    """
    return list(iter_files(root, PY))


def _imports(
    path: Path, *, is_member_expansion_enabled: bool = False
) -> set[str]:
    """提取指定 Python 文件中的所有导入模块名。

    Args: path, is_member_expansion_enabled。
    """
    tree = parse(path)
    if tree is None:
        return set()
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            names.add(node.module)
            if is_member_expansion_enabled:
                names.update(
                    f"{node.module}.{alias.name}" for alias in node.names
                )
    return names


def check_lib_has_no_project_nouns() -> list[Violation]:
    """检查基础库源码中是否包含项目专属名词。"""
    found: list[Violation] = []
    for path in _python(LIB_SRC):
        for number, line in enumerate(read(path).splitlines(), start=1):
            match = PROJECT_NOUNS.search(line)
            if match is not None:
                found.append(
                    Violation(
                        "lib 内不许出现项目名词",
                        at(path, number),
                        match.group(0),
                    )
                )
    return found


def _service_packages() -> dict[str, Path]:
    """映射各服务顶层包名与其源码目录路径。"""
    packages: dict[str, Path] = {}
    for service in service_dirs():
        src = service / "src"
        if not src.is_dir():
            continue
        for package in src.iterdir():
            if package.is_dir() and not package.name.startswith("_"):
                packages[package.name] = package
    return packages


def _domain_packages() -> dict[str, Path]:
    """映射各领域共享包名与其目录路径。"""
    if not DOMAIN.is_dir():
        return {}
    return {
        path.name: path for path in sorted(DOMAIN.iterdir()) if path.is_dir()
    }


def check_lib_imports_nothing_above() -> list[Violation]:
    """检查基础库是否反向依赖领域包或业务服务。"""
    upstream = set(_service_packages()) | set(_domain_packages()) | {"domain"}
    return [
        Violation("lib 不许 import domain 或 services", at(path), module)
        for path in _python(LIB_SRC)
        for module in _imports(path)
        if module.split(".")[0] in upstream
    ]


def check_lib_utils_is_a_leaf() -> list[Violation]:
    """检查基础库工具子包是否保持为无内部反向依赖的叶子包。"""
    return [
        Violation("lib.utils 不许 import lib 的其它子包", at(path), module)
        for path in _python(LIB_SRC / "lib" / "utils")
        for module in _imports(path)
        if module.startswith("lib.") and not module.startswith("lib.utils")
    ]


def check_services_do_not_import_each_other() -> list[Violation]:
    """检查不同服务之间是否存在直接代码导入。"""
    packages = _service_packages()
    return [
        Violation("服务之间不许互相 import", at(path), module)
        for package in packages.values()
        for path in _python(package)
        for module in _imports(path)
        if (target := packages.get(module.split(".")[0])) is not None
        and target.parent != package.parent
    ]


def check_feature_modules_use_public_face() -> list[Violation]:
    """检查功能模块间调用是否仅通过对方公开服务层。"""
    found: list[Violation] = []
    for package in _service_packages().values():
        apps = package / "apps"
        if not apps.is_dir():
            continue
        for feature in sorted(path for path in apps.iterdir() if path.is_dir()):
            found.extend(_cross_feature(package, apps, feature))
    return found


def check_ai_features_do_not_share_persistence() -> list[Violation]:
    """检查助手与知识库功能是否互相访问对方持久化层。"""
    packages = _service_packages()
    return [
        Violation("AI 功能不许共享持久化实现", at(path), module)
        for owner, sibling in (
            ("ai_assistant", "knowledge_server"),
            ("knowledge_server", "ai_assistant"),
        )
        if owner in packages
        for path in _python(packages[owner])
        for module in _imports(path, is_member_expansion_enabled=True)
        if module.startswith(f"{sibling}.")
        and {"crud", "models"} & set(module.split("."))
    ]


def _cross_feature(package: Path, apps: Path, feature: Path) -> list[Violation]:
    """检查单个功能模块是否绕过其他模块的公开服务层。

    Args: package, apps, feature。
    """
    others = {
        path.name
        for path in apps.iterdir()
        if path.is_dir() and path.name != feature.name
    }
    return [
        Violation("跨功能模块只走 services 公开面", at(path), module)
        for path in _python(feature)
        for module in _imports(path)
        if _reaches_inside(module, package.name, others)
    ]


def _reaches_inside(module: str, package: str, others: set[str]) -> bool:
    """判断导入路径是否直接引用其他功能模块的内部层。

    Args: module, package, others。
    """
    parts = module.split(".")
    if len(parts) < FEATURE_PATH_DEPTH:
        return False
    if parts[0] != package or parts[1] != "apps":
        return False
    return parts[2] in others and parts[3] != "services"


def check_no_core_config_utils_packages() -> list[Violation]:
    """检查服务顶层包下是否包含禁止的杂项子包。"""
    return [
        Violation(
            "服务下不许出现 core/ config/ utils/ 顶层包",
            at(child),
            f"{name}.{child.name}",
        )
        for name, package in _service_packages().items()
        for child in package.iterdir()
        if child.is_dir() and child.name in FORBIDDEN_SERVICE_PACKAGES
    ]


def check_domain_stays_flat() -> list[Violation]:
    """检查领域共享包是否依赖业务服务或其他领域共享包。"""
    packages = _domain_packages()
    services = set(_service_packages())
    found: list[Violation] = []
    for name, package in packages.items():
        forbidden = (set(packages) - {name}) | services
        found.extend(
            Violation("domain/* 不许 import 服务或彼此", at(path), module)
            for path in _python(package)
            for module in _imports(path)
            if module.split(".")[0] in forbidden
        )
    return found


def check_domain_has_no_persistence() -> list[Violation]:
    """检查领域共享包是否混入持久化或接口框架代码。"""
    found: list[Violation] = []
    for package in _domain_packages().values():
        found.extend(
            Violation(
                "domain/* 不许含 ORM 模型、CRUD 与依赖注入件",
                at(path),
                found_marker.group(0),
            )
            for path in _python(package)
            if (found_marker := PERSISTENCE_MARKERS.search(read(path)))
        )
    return found


def check_apps_do_not_import_scripts() -> list[Violation]:
    """检查业务功能代码是否导入脚本目录模块。"""
    found: list[Violation] = []
    for package in _service_packages().values():
        apps = package / "apps"
        if not apps.is_dir():
            continue
        found.extend(
            Violation("脚本不许进生产路径", at(path), module)
            for path in _python(apps)
            for module in _imports(path)
            if module == "scripts" or module.startswith("scripts.")
        )
    return found


def check_production_code_avoids_testing_package() -> list[Violation]:
    """检查生产代码是否引用测试辅助库。"""
    roots = [
        LIB_SRC,
        *_service_packages().values(),
        *_domain_packages().values(),
    ]
    return [
        Violation("生产代码不许 import lib.testing", at(path), module)
        for root in roots
        for path in _python(root)
        if "testing" not in path.parts and "tests" not in path.parts
        for module in _imports(path)
        if module.startswith("lib.testing")
    ]


def _own_schema(service: Path) -> str:
    """解析指定服务所属的数据库模式名。

    Args: service。
    """
    name = service.name.removesuffix("-server").replace("-", "_")
    return {
        "collector": "collect",
        "realtime_hub": "realtime",
        "ai_assistant": "assistant",
    }.get(name, name)


def check_migrations_touch_one_schema_only() -> list[Violation]:
    """检查各服务数据库迁移是否越权引用其他服务的模式。"""
    known = {
        "auth",
        "platform",
        "collect",
        "realtime",
        "assistant",
        "knowledge",
        "hierarchy",
        "opcua",
    }
    found: list[Violation] = []
    for service in service_artifact_dirs():
        own = _own_schema(service)
        versions = service / "migrations" / "versions"
        if not versions.is_dir():
            continue
        found.extend(
            Violation("一个服务的迁移不许动别的 schema", at(path), schema)
            for path in sorted(versions.glob("*.py"))
            for text in (strip_python_comments(read(path)),)
            for schema in sorted(known - {own})
            if _mentions_schema(text, schema)
        )
    return found


def _mentions_schema(text: str, schema: str) -> bool:
    """判断迁移源码文本是否引用指定数据库模式名。

    Args: text, schema。
    """
    qualified = rf"""(?<![\w'])"?{schema}"?\s*\."""
    named = rf"""\b(?:db_)?schema\s*=\s*['"]{schema}['"]"""
    return re.search(f"{qualified}|{named}", text, re.IGNORECASE) is not None


def check_services_are_documented() -> list[Violation]:
    """检查每个服务目录是否包含必备文档与配置清单。"""
    return [
        Violation("服务缺必备文件", at(service), name)
        for service in service_dirs()
        for name in REQUIRED_SERVICE_FILES
        if not (service / name).is_file()
    ]


def check_context_map_is_complete() -> list[Violation]:
    """检查根上下文地图是否登记了全部现有服务。"""
    context_map = ROOT / "CONTEXT-MAP.md"
    if not context_map.is_file():
        return [Violation("缺 CONTEXT-MAP.md", at(ROOT), "上下文地图是入口")]
    text = read(context_map)
    return [
        Violation("CONTEXT-MAP.md 未登记该服务", at(context_map), service.name)
        for service in service_dirs()
        if service.name not in text
    ]


CHECKS = (  # 本闸执行的全部检查项。
    check_lib_has_no_project_nouns,
    check_lib_imports_nothing_above,
    check_lib_utils_is_a_leaf,
    check_services_do_not_import_each_other,
    check_feature_modules_use_public_face,
    check_ai_features_do_not_share_persistence,
    check_no_core_config_utils_packages,
    check_domain_stays_flat,
    check_domain_has_no_persistence,
    check_apps_do_not_import_scripts,
    check_production_code_avoids_testing_package,
    check_migrations_touch_one_schema_only,
    check_services_are_documented,
    check_context_map_is_complete,
)


if __name__ == "__main__":
    raise SystemExit(main("后端结构检查", CHECKS))
