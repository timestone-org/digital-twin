#!/usr/bin/env python3
"""校验供应链安全与仓库卫生约束。"""

from __future__ import annotations

import ast
import re
from pathlib import Path

from _report import (
    PY,
    ROOT,
    FuncDef,
    Violation,
    at,
    functions,
    iter_files,
    main,
    parse,
    read,
    run_git,
)

WORKFLOWS = ROOT / ".github" / "workflows"  # 工作流配置目录
ACTIONS = ROOT / ".github" / "actions"  # 自定义 Action 目录
GATES = ROOT / "scripts" / "gates"  # 门禁脚本目录
LOCKFILES = (  # 必须入仓的依赖锁文件
    "server/uv.lock",
    "web/pnpm-lock.yaml",
    "server/services/platform-server/nodetools/package-lock.json",
)

USES = re.compile(r"^\s*(?:-\s*)?uses:\s*(?P<ref>\S+)")  # Action 引用模式
# 固定到 40 位提交 SHA 的外部 Action 引用
PINNED = re.compile(r"^[\w.-]+/[\w.-]+(?:/[\w.-]+)*@[0-9a-f]{40}$")
LOCAL_ACTION = re.compile(r"^\./")  # 本地相对路径 Action 模式
# Compose 中的镜像引用匹配模式
DOCKER_IMAGE = re.compile(r"^\s*image:\s+(?P<image>[\w./-]+:?[\w.-]*)")
DOCKER_FROM = re.compile(  # Dockerfile FROM 指令匹配模式
    r"^\s*FROM\s+(?:--platform=\S+\s+)?"
    r"(?P<image>[\w./-]+:?[\w.-]*)(?:@\S+)?"
    r"(?:\s+AS\s+(?P<stage>[\w.-]+))?",
    re.IGNORECASE,
)
# CI 自动重试配置匹配模式
RETRY_MARKERS = re.compile(
    r"continue-on-error:\s*true|nick-fields/retry|retry-on-failure|--reruns"
)
YAML = frozenset({".yml", ".yaml"})  # YAML 文件后缀集合


def _workflows() -> list[Path]:
    """列出仓库中的工作流配置文件。"""
    return list(iter_files(WORKFLOWS, YAML))


def _action_files() -> list[Path]:
    """列出仓库中的自定义 Action 配置文件。"""
    return list(iter_files(ACTIONS, YAML))


def _ci_yaml_files() -> list[Path]:
    """列出全部工作流与自定义 Action 配置文件。"""
    return [*_workflows(), *_action_files()]


def _tracked_files() -> set[str]:
    """获取版本库已跟踪的文件路径集合。"""
    return set(run_git("ls-files").splitlines())


def check_actions_are_pinned_by_sha() -> list[Violation]:
    """校验第三方 Action 均已固定到完整提交 SHA。"""
    found: list[Violation] = []
    for path in _ci_yaml_files():
        for number, line in enumerate(read(path).splitlines(), start=1):
            match = USES.match(line)
            if match is None:
                continue
            reference = match.group("ref").strip("'\"")
            if LOCAL_ACTION.match(reference) or PINNED.match(reference):
                continue
            found.append(
                Violation(
                    "Action 必须按 commit SHA 固定",
                    at(path, number),
                    f"{reference}；tag 可被重新指向",
                )
            )
    return found


def check_no_latest_tag() -> list[Violation]:
    """校验所有镜像引用均固定版本且未使用 latest 标签。"""
    found: list[Violation] = []
    targets = [*_ci_yaml_files(), *_dockerfiles(), *_compose_files()]
    for path in targets:
        stages: set[str] = set()
        for number, line in enumerate(read(path).splitlines(), start=1):
            image = _read_image_reference(line, stages)
            if image is None:
                continue
            if image.endswith(":latest") or ":" not in image.split("/")[-1]:
                found.append(
                    Violation(
                        "镜像必须钉住版本，不许 latest",
                        at(path, number),
                        image,
                    )
                )
    return found


def _read_image_reference(line: str, stages: set[str]) -> str | None:
    """提取外部镜像引用并登记已声明的构建阶段。

    Args: line, stages。
    """
    match = DOCKER_FROM.match(line)
    if match is None:
        match = DOCKER_IMAGE.match(line)
        return match.group("image") if match is not None else None
    image = match.group("image")
    is_local_stage = image.casefold() in stages
    stage = match.group("stage")
    if stage is not None:
        stages.add(stage.casefold())
    return None if is_local_stage else image


def _dockerfiles() -> list[Path]:
    """列出仓库中除依赖目录外的全部 Dockerfile。"""
    names = run_git("ls-files", "--cached", "--others", "--exclude-standard")
    return sorted(
        path
        for name in names.splitlines()
        if Path(name).name.startswith("Dockerfile")
        and "node_modules" not in Path(name).parts
        and (path := ROOT / name).is_file()
    )


def _compose_files() -> list[Path]:
    """列出 docker 目录下的 Compose 配置文件。"""
    return sorted((ROOT / "docker").glob("compose*.y*ml"))


def check_lockfiles_are_committed() -> list[Violation]:
    """校验各依赖锁文件均已提交至版本库。"""
    tracked = _tracked_files()
    return [
        Violation("锁文件必须提交进仓", at(ROOT / name), name)
        for name in LOCKFILES
        if name not in tracked
    ]


def check_no_secret_files_tracked() -> list[Violation]:
    """校验非模板环境密钥文件未被提交至版本库。"""
    return [
        Violation("密钥文件不许进版本库", at(ROOT / name), name)
        for name in sorted(_tracked_files())
        if Path(name).name.startswith(".env")
        and not Path(name).name.endswith((".example", ".template"))
    ]


STAGE_FROM = re.compile(r"^\s*FROM\b", re.IGNORECASE)  # 构建阶段起始指令
STAGE_USER = re.compile(r"^\s*USER\s+(\S+)", re.IGNORECASE)  # 阶段用户指令


def _final_stage_user(text: str) -> str | None:
    """提取 Dockerfile 最终阶段生效的运行用户。

    Args: text。
    """
    current_user: str | None = None
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if STAGE_FROM.match(line):
            current_user = None
            continue
        matched = STAGE_USER.match(line)
        if matched is not None:
            current_user = matched.group(1)
    return current_user


def _is_root_user(spec: str) -> bool:
    """判断用户声明是否指向 root 或 UID 0。

    Args: spec。
    """
    user = spec.split(":", 1)[0].strip().lower()
    if not user or user == "root":
        return True
    return user.isdigit() and int(user) == 0


def check_images_run_as_non_root() -> list[Violation]:
    """校验镜像最终阶段以非 root 用户运行且未打包 .env 文件。"""
    found: list[Violation] = []
    for path in _dockerfiles():
        text = read(path)
        final_user = _final_stage_user(text)
        if final_user is None:
            found.append(
                Violation(
                    "镜像必须以非 root 运行",
                    at(path),
                    "最终阶段缺 USER 指令",
                )
            )
        elif _is_root_user(final_user):
            found.append(
                Violation(
                    "镜像必须以非 root 运行",
                    at(path),
                    f"最终阶段 USER 为 {final_user}",
                )
            )
        if re.search(r"^COPY[^\n]*\.env", text, re.MULTILINE):
            found.append(
                Violation(
                    "镜像里不许出现 .env", at(path), "配置走运行时环境变量"
                )
            )
    return found


def check_ci_has_no_retries() -> list[Violation]:
    """校验 CI 配置未启用自动重试。"""
    found: list[Violation] = []
    for path in _ci_yaml_files():
        for number, line in enumerate(read(path).splitlines(), start=1):
            match = RETRY_MARKERS.search(line)
            if match is not None:
                found.append(
                    Violation(
                        "CI 不许配置自动重试",
                        at(path, number),
                        f"{match.group(0)}；偶发失败按 P1 缺陷处理",
                    )
                )
    return found


def check_every_push_is_covered() -> list[Violation]:
    """校验至少存在一条在 push 事件触发的 CI 工作流。"""
    if not WORKFLOWS.is_dir():
        return [Violation("缺 .github/workflows", at(ROOT), "CI 必须存在")]
    for path in _workflows():
        text = read(path)
        if re.search(r"^on:", text, re.MULTILINE) and "push:" in text:
            return []
    return [
        Violation(
            "必须有 push 触发的流水线",
            at(WORKFLOWS),
            "只在 PR 上跑等于放过直推与分支上的红灯",
        )
    ]


def _is_subprocess_run(call: ast.Call) -> bool:
    """判断调用节点是否为 subprocess.run。

    Args: call。
    """
    func = call.func
    return (
        isinstance(func, ast.Attribute)
        and func.attr == "run"
        and isinstance(func.value, ast.Name)
        and func.value.id == "subprocess"
    )


def _checks_by_flag(call: ast.Call) -> bool:
    """判断外部命令调用是否显式开启失败抛错标志。

    Args: call。
    """
    return any(
        keyword.arg == "check"
        and isinstance(keyword.value, ast.Constant)
        and keyword.value.value is True
        for keyword in call.keywords
    )


def _swallows_failure(node: FuncDef) -> bool:
    """判断函数内是否存在未校验退出状态的外部命令调用。

    Args: node。
    """
    calls = [
        child
        for child in ast.walk(node)
        if isinstance(child, ast.Call) and _is_subprocess_run(child)
    ]
    if not calls or all(_checks_by_flag(call) for call in calls):
        return False
    return not any(
        isinstance(child, ast.Attribute) and child.attr == "returncode"
        for child in ast.walk(node)
    )


def check_gates_do_not_swallow_command_failures() -> list[Violation]:
    """校验所有门禁脚本均检查外部命令的执行结果。"""
    found: list[Violation] = []
    for path in iter_files(GATES, PY):
        tree = parse(path)
        if tree is None:
            continue
        found.extend(
            Violation(
                "闸门吞掉外部命令的失败", at(path, node.lineno), node.name
            )
            for node in functions(tree)
            if _swallows_failure(node)
        )
    return found


CHECKS = (  # 本门禁启用的全部检查项
    check_actions_are_pinned_by_sha,
    check_no_latest_tag,
    check_lockfiles_are_committed,
    check_no_secret_files_tracked,
    check_images_run_as_non_root,
    check_ci_has_no_retries,
    check_every_push_is_covered,
    check_gates_do_not_swallow_command_failures,
)


if __name__ == "__main__":
    raise SystemExit(main("供应链与仓库卫生检查", CHECKS))
