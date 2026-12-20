#!/usr/bin/env python3
"""类型检查覆盖范围自检闸。

校验静态类型检查报告分析的文件数是否覆盖配置范围内的全部后端源码。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import cast

from _report import PY, SERVER, Violation, iter_files, main, read

REQUIRED_ARGS = 2  # 命令行至少需包含脚本名与报告路径两个参数。
SCOPES = (  # 应纳入静态类型检查覆盖范围的源码目录模式。
    "lib/src",
    "domain/*/src",
    "services/*/src",
    "services/*/scripts",
    "services/ai-server/*/scripts",
    "deploy",
)
EXCLUDED = ("migrations", "tests")  # 统计源码覆盖数时排除的目录名。


def expected_sources() -> list[Path]:
    """收集类型检查范围配置下应被覆盖的全部 Python 源码文件。"""
    found: list[Path] = []
    for scope in SCOPES:
        for root in sorted(SERVER.glob(scope)):
            found.extend(
                path
                for path in iter_files(root, PY)
                if not set(EXCLUDED) & set(path.parts)
            )
    return found


def _analysed() -> int:
    """从类型检查报告文件中读取已分析的文件数量。"""
    report = cast("dict[str, object]", json.loads(read(Path(sys.argv[1]))))
    summary = report.get("summary")
    if not isinstance(summary, dict):
        return 0
    count = cast("dict[str, object]", summary).get("filesAnalyzed")
    return count if isinstance(count, int) else 0


def check_scope_covers_every_source() -> list[Violation]:
    """检查类型检查报告分析的文件数是否覆盖全部预期源码。"""
    expected = expected_sources()
    analysed = _analysed()
    sys.stdout.write(
        f"pyright 分析了 {analysed} 个文件，源码 {len(expected)} 个\n"
    )
    if analysed >= len(expected):
        return []
    return [
        Violation(
            "类型检查覆盖不到全部源码",
            "server/pyproject.toml [tool.pyright] include",
            f"只看了 {analysed} 个，少于源码的 {len(expected)} 个"
            "；pyright 的单个 * 匹配不到目录层，要写 **",
        )
    ]


CHECKS = (check_scope_covers_every_source,)  # 本闸执行的全部检查项。


if __name__ == "__main__":
    if len(sys.argv) < REQUIRED_ARGS:
        sys.stderr.write("用法：check_typecheck_scope.py <pyright.json>\n")
        raise SystemExit(2)
    raise SystemExit(main("类型检查范围自检", CHECKS))
