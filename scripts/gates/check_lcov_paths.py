#!/usr/bin/env python3
"""校验 LCOV 覆盖率报告非空且文件路径均可相对仓库根解析。"""

from __future__ import annotations

import sys
from pathlib import Path

from _report import ROOT, Violation, main, read

REQUIRED_ARGS = 2  # 最少命令行参数个数
SHOWN = 5  # 违规详情中展示的样例数量


def _sf_paths() -> list[str]:
    """提取 LCOV 报告中记录的全部源文件路径。"""
    report = Path(sys.argv[1])
    return [
        line.removeprefix("SF:").strip()
        for line in read(report).splitlines()
        if line.startswith("SF:")
    ]


def check_report_not_empty() -> list[Violation]:
    """校验 LCOV 报告至少包含一条源文件记录。"""
    if _sf_paths():
        return []
    return [
        Violation(
            "lcov 里没有任何 SF 记录",
            sys.argv[1],
            "覆盖率报告是空的，先查测试是否真跑了",
        )
    ]


def check_sf_paths_resolve_from_repo_root() -> list[Violation]:
    """校验报告中的每条源文件路径均可从仓库根定位到文件。"""
    missing = [path for path in _sf_paths() if not (ROOT / path).is_file()]
    if not missing:
        return []
    return [
        Violation(
            "SF 路径无法在仓库根解析",
            sys.argv[1],
            f"{len(missing)} 条，如 {'、'.join(missing[:SHOWN])}；"
            "diff-cover 在仓库根比对，SF 必须写成仓库根相对路径",
        )
    ]


CHECKS = (  # 本门禁启用的全部检查项
    check_report_not_empty,
    check_sf_paths_resolve_from_repo_root,
)


if __name__ == "__main__":
    if len(sys.argv) < REQUIRED_ARGS:
        sys.stderr.write("用法：check_lcov_paths.py <lcov.info>\n")
        raise SystemExit(2)
    raise SystemExit(main("lcov 路径口径检查", CHECKS))
