#!/usr/bin/env python3
"""校验各服务提交的 openapi.json 与当前代码契约一致。"""

from __future__ import annotations

import os
import re
import shlex
import subprocess
from pathlib import Path

from ci_scope import selected_service

from _report import ROOT, GateError, Violation, main, read

WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"  # CI 主工作流文件
MARK = "openapi.json 与代码一致"  # CI 步骤名称识别标识
RULE = "openapi.json 必须与代码一致"  # 违规规则文案
DRIFTED = "openapi.json 与代码不一致"  # 契约漂移输出特征文案

# 匹配的 CI 步骤标题行模式
_NAME = re.compile(rf"^\s*- name:.*{re.escape(MARK)}\s*$")
_STEP = re.compile(r"^\s*- (?:name|uses):")  # 下一步骤起始行模式
# 步骤工作目录与执行命令字段模式
_FIELD = re.compile(r"^\s*(working-directory|run):\s*(.+?)\s*$")


def _step_at(lines: list[str], start: int) -> tuple[Path, list[str]]:
    """提取单个 OpenAPI 校验步骤的工作目录与执行命令。

    Args: lines, start。
    """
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
    if not where or not command:
        raise GateError(f"{WORKFLOW.name} 第 {start + 1} 行那一步缺目录或命令")
    return ROOT / where, shlex.split(command)


def configured_steps() -> list[tuple[Path, list[str]]]:
    """获取 CI 工作流中配置的全部 OpenAPI 一致性校验步骤。"""
    lines = read(WORKFLOW).splitlines()
    made = [
        _step_at(lines, at)
        for at, line in enumerate(lines)
        if _NAME.match(line)
    ]
    if not made:
        raise GateError(f"{WORKFLOW.name} 里找不到判 openapi 的步骤")
    return made


def _checked() -> list[Violation]:
    """逐项核对所选服务的 openapi.json 是否与代码一致。"""
    made: list[Violation] = []
    for where, command in configured_steps():
        if not selected_service(where.name):
            continue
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
        if DRIFTED not in done.stderr:
            raise GateError(
                f"{where.name} 的导出脚本没跑起来："
                f"{done.stderr.strip()[-300:]}"
            )
        made.append(
            Violation(
                rule=RULE,
                where=str(where.relative_to(ROOT)),
                detail="重新跑一遍这个服务的 scripts/export_openapi.py 再提交",
            )
        )
    return made


if __name__ == "__main__":
    raise SystemExit(main("openapi 一致性", [_checked]))
