#!/usr/bin/env python3
"""OpenAPI 生成的前端类型与仓内文件一致：ci-gates.md §2。

⚠ 命令与工作目录从 `ci.yml` 里现读，不另抄一份清单，避免本地快闸与主干漂移。
"""

from __future__ import annotations

import os
import re
import shlex
import subprocess
from pathlib import Path

from _report import ROOT, GateError, Violation, main, read

WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"
MARK = "生成类型与 OpenAPI 一致"
RULE = "OpenAPI 生成的前端类型必须与代码一致"
DRIFTED = "与 OpenAPI 不一致"

_NAME = re.compile(rf"^\s*- name:\s*(?P<title>.*{re.escape(MARK)})\s*$")
_STEP = re.compile(r"^\s*- (?:name|uses):")
_FIELD = re.compile(r"^\s*(working-directory|run):\s*(.+?)\s*$")


def _step_at(lines: list[str], start: int) -> tuple[Path, list[str]]:
    """读取单个生成类型校验步骤的工作目录与命令。Args: lines, start。"""
    where = ""
    command = ""
    for line in lines[start + 1 :]:
        if _STEP.match(line):
            break
        found = _FIELD.match(line)
        if found is None:
            continue
        if found.group(1) == "run":
            command = found.group(2)
        else:
            where = found.group(2)
    if not command:
        raise GateError(f"{WORKFLOW.name} 第 {start + 1} 行缺少执行命令")
    directory = ROOT / where if where else ROOT
    return directory, shlex.split(command)


def configured_steps() -> list[tuple[Path, list[str]]]:
    """从 `ci.yml` 解析全部生成类型一致性检查步骤。"""
    lines = read(WORKFLOW).splitlines()
    made = [
        _step_at(lines, at)
        for at, line in enumerate(lines)
        if _NAME.match(line)
    ]
    if not made:
        raise GateError(f"{WORKFLOW.name} 里找不到生成类型一致性步骤")
    return made


def check_generated_types() -> list[Violation]:
    """逐项运行生成类型 `--check`，区分类型漂移与环境故障。"""
    made: list[Violation] = []
    for where, command in configured_steps():
        done = subprocess.run(
            command,
            cwd=where,
            env=dict(os.environ),
            capture_output=True,
            text=True,
            check=False,
        )
        if done.returncode == 0:
            continue
        output = (done.stderr or done.stdout).strip()
        if DRIFTED not in output:
            raise GateError(f"生成类型检查未跑起来：{output[-300:]}")
        made.append(
            Violation(
                rule=RULE,
                where=" ".join(command),
                detail=f"{output}；去掉 --check 重新导出并提交",
            )
        )
    return made


if __name__ == "__main__":
    raise SystemExit(main("生成类型一致性", [check_generated_types]))
