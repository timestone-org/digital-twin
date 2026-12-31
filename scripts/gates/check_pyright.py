#!/usr/bin/env python3
"""从 pyright 原始输出提取 JSON 报告并校验零类型错误。"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import cast

from _report import Violation, main, read

REQUIRED_ARGS = 3  # 最少命令行参数个数
MAX_SHOWN = 50  # 错误输出最多展示的条数


def _extract() -> dict[str, object]:
    """从原始输出提取 JSON 报告正文并写入目标文件。"""
    raw = read(Path(sys.argv[1])).splitlines()
    for index, line in enumerate(raw):
        if line.rstrip() == "{":
            body = "\n".join(raw[index:])
            Path(sys.argv[2]).write_text(body, encoding="utf-8")
            return cast("dict[str, object]", json.loads(body))
    sys.stderr.write("pyright 没有产出 JSON，原始输出：\n")
    sys.stderr.write("\n".join(raw[:20]) + "\n")
    raise SystemExit(1)


def _diagnostics(report: dict[str, object]) -> list[dict[str, object]]:
    """提取报告中的诊断条目列表。

    Args: report。
    """
    raw = report.get("generalDiagnostics")
    if not isinstance(raw, list):
        return []
    items = cast("list[object]", raw)
    return [
        cast("dict[str, object]", item)
        for item in items
        if isinstance(item, dict)
    ]


def _where(item: dict[str, object]) -> str:
    """格式化单条诊断对应的文件与行号位置。

    Args: item。
    """
    span = item.get("range")
    line = 0
    if isinstance(span, dict):
        start = cast("dict[str, object]", span).get("start")
        if isinstance(start, dict):
            raw = cast("dict[str, object]", start).get("line")
            line = raw + 1 if isinstance(raw, int) else 0
    return f"{item.get('file')}:{line}"


def check_no_type_errors() -> list[Violation]:
    """校验类型检查报告不包含任何错误级别诊断。"""
    report = _extract()
    errors = [
        item for item in _diagnostics(report) if item.get("severity") == "error"
    ]
    for item in errors[:MAX_SHOWN]:
        sys.stderr.write(
            f"  {_where(item)} {item.get('rule')}: {item.get('message')}\n"
        )
    if not errors:
        return []
    return [
        Violation("类型检查有错误", "pyright", f"{len(errors)} 处，见上面逐条")
    ]


CHECKS = (check_no_type_errors,)  # 本门禁启用的全部检查项


if __name__ == "__main__":
    if len(sys.argv) < REQUIRED_ARGS:
        sys.stderr.write("用法：check_pyright.py <原始输出> <目标 json>\n")
        raise SystemExit(2)
    raise SystemExit(main("类型检查", CHECKS))
