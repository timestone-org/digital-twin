#!/usr/bin/env python3
"""前端包依赖方向与无环检查闸。

校验共享包登记完整性、分层单向依赖规则与前端模块依赖图无循环。
"""

from __future__ import annotations

import re
from pathlib import Path

from _report import (
    WEB,
    Violation,
    at,
    main,
    read,
    strip_ts_comments,
    web_sources,
)

ALLOWED: dict[str, frozenset[str]] = {  # 各共享包允许依赖的上游包映射。
    "contracts": frozenset(),
    "tokens": frozenset(),
    "security": frozenset(),
    "twin-config": frozenset({"contracts"}),
    "datasources": frozenset({"contracts"}),
    "ui": frozenset({"contracts", "tokens"}),
    "three-core": frozenset({"contracts", "tokens", "twin-config", "ui"}),
    "twin2d": frozenset({"contracts", "ui"}),
    "modules": frozenset(
        {"contracts", "three-core", "tokens", "twin-config", "twin2d", "ui"}
    ),
    "runtime": frozenset({"contracts", "modules", "security", "ui"}),
}

# 静态导入与再导出路径匹配模式。
IMPORT = re.compile(
    r"""(?:import|export)[\s\S]*?from\s*['"](?P<target>[^'"]+)['"]"""
)
# 动态导入路径匹配模式。
DYNAMIC_IMPORT = re.compile(r"""import\s*\(\s*['"](?P<target>[^'"]+)['"]""")
# 工作区共享包名匹配模式。
PACKAGE_IMPORT = re.compile(r"^@dt/(?P<name>[a-z][a-z0-9-]*)")
# 导入路径补全候选后缀。
EXTENSIONS = (".ts", ".vue", ".tsx", "/index.ts", "/index.vue")


def _package_of(path: Path) -> str | None:
    """获取文件所属的前端共享包名称。

    Args: path。
    """
    parts = path.parts
    if "packages" not in parts:
        return None
    return parts[parts.index("packages") + 1]


def _imports(path: Path) -> list[str]:
    """提取前端文件中的全部静态与动态导入目标。

    Args: path。
    """
    text = strip_ts_comments(read(path))
    targets = [match.group("target") for match in IMPORT.finditer(text)]
    targets.extend(
        match.group("target") for match in DYNAMIC_IMPORT.finditer(text)
    )
    return targets


def check_packages_declare_their_layer() -> list[Violation]:
    """检查所有共享包目录是否已在分层依赖表中登记。"""
    packages = WEB / "packages"
    if not packages.is_dir():
        return []
    return [
        Violation(
            "新增包必须先登记进依赖表",
            at(directory),
            f"{directory.name} 不在 project-structure-typescript.md §2 的表里",
        )
        for directory in sorted(packages.iterdir())
        if directory.is_dir() and directory.name not in ALLOWED
    ]


def check_layer_direction() -> list[Violation]:
    """检查共享包间的导入方向是否严格符合分层依赖表。"""
    found: list[Violation] = []
    for path in web_sources():
        owner = _package_of(path)
        if owner is None or owner not in ALLOWED:
            continue
        for target in _imports(path):
            match = PACKAGE_IMPORT.match(target)
            if match is None:
                continue
            name = match.group("name")
            if name == owner or name in ALLOWED[owner]:
                continue
            found.append(
                Violation(
                    "包依赖方向违规",
                    at(path),
                    f"@dt/{owner} → @dt/{name}；只能向上依赖",
                )
            )
    return found


def _resolve(path: Path, target: str) -> Path | None:
    """将导入目标解析为仓库内的具体文件路径。

    Args: path, target。
    """
    if target.startswith("."):
        base = (path.parent / target).resolve()
    elif target.startswith("@/"):
        base = WEB / "app" / "src" / target.removeprefix("@/")
    else:
        match = PACKAGE_IMPORT.match(target)
        if match is None:
            return None
        base = WEB / "packages" / match.group("name") / "src" / "index.ts"
    if base.is_file():
        return base
    for suffix in EXTENSIONS:
        candidate = Path(f"{base}{suffix}")
        if candidate.is_file():
            return candidate
    return None


def _graph() -> dict[Path, list[Path]]:
    """构建全部前端源码文件之间的仓内导入依赖图。"""
    graph: dict[Path, list[Path]] = {}
    for path in web_sources():
        edges = [_resolve(path, target) for target in _imports(path)]
        graph[path] = [edge for edge in edges if edge is not None]
    return graph


def check_no_import_cycles() -> list[Violation]:
    """检查前端源码依赖图中是否存在循环依赖。"""
    graph = _graph()
    seen: set[Path] = set()
    stack: list[Path] = []
    found: list[Violation] = []

    def walk(node: Path) -> None:
        """从指定模块节点出发检测可达路径中的依赖环。

        Args: node。
        """
        if node in stack:
            cycle = [*stack[stack.index(node) :], node]
            found.append(
                Violation(
                    "禁止循环依赖",
                    at(cycle[0]),
                    " → ".join(item.name for item in cycle),
                )
            )
            return
        if node in seen:
            return
        seen.add(node)
        stack.append(node)
        for child in graph.get(node, []):
            walk(child)
        stack.pop()

    for node in sorted(graph):
        walk(node)
    return found


CHECKS = (  # 本闸执行的全部检查项。
    check_packages_declare_their_layer,
    check_layer_direction,
    check_no_import_cycles,
)


if __name__ == "__main__":
    raise SystemExit(main("前端依赖图检查", CHECKS))
