#!/usr/bin/env python3
"""校验各服务 Dockerfile 是否完整拷贝所依赖的 workspace 成员。"""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

from _report import SERVER, GateError, Violation, at, main, read, service_dirs

WORKSPACE_ROOTS = ("lib", "domain")  # 本地 workspace 成员根目录
DEPENDENCY = re.compile(r"^\s*[\"']([a-z][a-z0-9_-]*)")  # 依赖项名称模式


def _declared_dependencies(service: Path) -> set[str]:
    """提取服务声明的依赖包名集合。

    Args: service。
    """
    manifest = service / "pyproject.toml"
    if not manifest.is_file():
        return set()
    data = tomllib.loads(read(manifest))
    project = data.get("project", {})
    raw = project.get("dependencies", [])
    names: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        names.add(re.split(r"[\[<>=!~ ]", item, maxsplit=1)[0].strip())
    return names


def _workspace_members() -> dict[str, str]:
    """建立 workspace 成员包名到相对 server 目录路径的映射。"""
    root = SERVER
    if not root.is_dir():
        raise GateError(f"server 目录不存在：{root}")
    members: dict[str, str] = {}
    for parent in WORKSPACE_ROOTS:
        base = root / parent
        if not base.is_dir():
            continue
        own = (base / "pyproject.toml").is_file()
        candidates = [base] if own else list(base.iterdir())
        for path in candidates:
            manifest = path / "pyproject.toml"
            if not manifest.is_file():
                continue
            data = tomllib.loads(read(manifest))
            name = data.get("project", {}).get("name")
            if isinstance(name, str):
                members[name] = str(path.relative_to(root))
    if not members:
        raise GateError(f"未在 {root} 下找到 workspace 成员")
    return members


def check_dockerfile_copies_every_member_it_needs() -> list[Violation]:
    """校验 Dockerfile 均拷齐服务依赖的 workspace 成员配置与源码。"""
    members = _workspace_members()
    found: list[Violation] = []
    for service in service_dirs():
        dockerfile = service / "Dockerfile"
        if not dockerfile.is_file():
            continue
        text = read(dockerfile)
        for dependency in sorted(_declared_dependencies(service)):
            directory = members.get(dependency)
            if directory is None:
                continue
            if f"{directory}/pyproject.toml" not in text:
                found.append(
                    Violation(
                        "Dockerfile 少拷 workspace 成员的 pyproject",
                        at(dockerfile),
                        f"依赖 {dependency}，需拷 {directory}/pyproject.toml",
                    )
                )
            if f"COPY {directory}/ " not in text:
                found.append(
                    Violation(
                        "Dockerfile 少拷 workspace 成员的源码",
                        at(dockerfile),
                        f"依赖 {dependency}，需 COPY {directory}/ {directory}/",
                    )
                )
    return found


CHECKS = (check_dockerfile_copies_every_member_it_needs,)  # 本门禁检查项


if __name__ == "__main__":
    raise SystemExit(main("镜像 workspace 成员检查", CHECKS))
