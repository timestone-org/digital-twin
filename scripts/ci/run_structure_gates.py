#!/usr/bin/env python3
"""并行执行 Stage 1 只读结构与规范闸，见 docs/agents/ci-gates.md。"""

from __future__ import annotations

import os
import subprocess
import sys
import time
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # 仓库根目录
GATES_DIR = ROOT / "scripts" / "gates"  # 闸门脚本目录

# 按耗时从长到短排列，避免并行尾端落单。
STRUCTURE_GATES = (
    "check_python_style.py",
    "check_python_naming.py",
    "check_comments.py",
    "check_python_runtime.py",
    "check_logging.py",
    "check_tests.py",
    "check_structure_python.py",
    "check_config_secrets.py",
    "check_ts_style.py",
    "check_web_deps.py",
    "check_migrations.py",
    "check_structure_web.py",
    "check_web_styles.py",
    "check_api_contract.py",
    "check_wire_shapes.py",
    "check_docker_workspace.py",
)

DEFAULT_WORKERS = 4  # 无法探测 CPU 核数时的默认并发数


@dataclass(frozen=True)
class GateOutcome:
    """单项只读闸门的执行结果。"""

    script: Path
    returncode: int
    elapsed_s: float
    stdout: str
    stderr: str


def _execute(script: Path, python_executable: str) -> GateOutcome:
    """运行单个闸门脚本并记录输出与耗时。Args: script, python_executable。"""
    started_s = time.monotonic()
    completed = subprocess.run(  # noqa: S603 - 仅执行固定的仓内闸门脚本
        [python_executable, str(script)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    return GateOutcome(
        script=script,
        returncode=completed.returncode,
        elapsed_s=time.monotonic() - started_s,
        stdout=completed.stdout,
        stderr=completed.stderr,
    )


def run_gates(
    scripts: Sequence[Path],
    python_executable: str = sys.executable,
    max_workers: int | None = None,
) -> int:
    """并行执行全部闸门，汇总耗时并在任一失败时返回 1。

    Args: scripts, python_executable, max_workers。
    """
    workers = max_workers or max(1, os.cpu_count() or DEFAULT_WORKERS)
    started_s = time.monotonic()
    failures: list[GateOutcome] = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [
            pool.submit(_execute, script, python_executable)
            for script in scripts
        ]
        for future in as_completed(futures):
            outcome = future.result()
            status = "PASS" if outcome.returncode == 0 else "FAIL"
            sys.stdout.write(
                f"[{status}] {outcome.script.name:<28s}"
                f" {outcome.elapsed_s:5.2f}s\n"
            )
            if outcome.returncode != 0:
                failures.append(outcome)
    for outcome in failures:
        sys.stderr.write(f"\n── 失败：{outcome.script.name} ──\n")
        if outcome.stdout:
            sys.stderr.write(outcome.stdout)
        if outcome.stderr:
            sys.stderr.write(outcome.stderr)
    total_s = time.monotonic() - started_s
    sys.stdout.write(
        f"结构与规范闸共 {len(scripts)} 项，失败 {len(failures)} 项，"
        f"耗时 {total_s:.2f}s（{workers} 路并行）\n"
    )
    return 1 if failures else 0


def main() -> int:
    """按固定清单执行全部 Stage 1 只读闸门。"""
    return run_gates([GATES_DIR / name for name in STRUCTURE_GATES])


if __name__ == "__main__":
    raise SystemExit(main())
