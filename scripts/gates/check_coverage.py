#!/usr/bin/env python3
"""校验当前覆盖率不低于封顶基线，并支持刷新基线记录。"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from xml.etree import ElementTree

from _report import Violation, main, read

# 覆盖率基线记录文件路径
BASELINE = Path(__file__).resolve().parent / "coverage-baseline.json"
REQUIRED_ARGS = 3  # 最少命令行参数个数
TOLERANCE = 0.1  # 覆盖率比对容许误差
CEILING = {"lines": 90.0, "branches": 80.0}  # 棘轮基线封顶值

# LCOV 行总数记录匹配模式
LCOV_LINES_FOUND = re.compile(r"^LF:(?P<count>\d+)$", re.MULTILINE)
# LCOV 行命中记录匹配模式
LCOV_LINES_HIT = re.compile(r"^LH:(?P<count>\d+)$", re.MULTILINE)
# LCOV 分支总数记录匹配模式
LCOV_BRANCHES_FOUND = re.compile(r"^BRF:(?P<count>\d+)$", re.MULTILINE)
# LCOV 分支命中记录匹配模式
LCOV_BRANCHES_HIT = re.compile(r"^BRH:(?P<count>\d+)$", re.MULTILINE)


def _percent(hit: int, found: int) -> float:
    """计算命中率百分比，总数为零时返回满分。

    Args: hit, found。
    """
    return round(hit * 100 / found, 2) if found else 100.0


def _from_cobertura(path: Path) -> dict[str, float]:
    """从 Cobertura XML 报告提取行与分支覆盖率。

    Args: path。
    """
    root = ElementTree.parse(path).getroot()
    return {
        "lines": round(float(root.get("line-rate", "0")) * 100, 2),
        "branches": round(float(root.get("branch-rate", "0")) * 100, 2),
    }


def _sum(pattern: re.Pattern[str], text: str) -> int:
    """汇总文本中所有匹配记录的计数值。

    Args: pattern, text。
    """
    return sum(int(match.group("count")) for match in pattern.finditer(text))


def _from_lcov(path: Path) -> dict[str, float]:
    """从 LCOV 报告提取行与分支覆盖率。

    Args: path。
    """
    text = read(path)
    return {
        "lines": _percent(
            _sum(LCOV_LINES_HIT, text), _sum(LCOV_LINES_FOUND, text)
        ),
        "branches": _percent(
            _sum(LCOV_BRANCHES_HIT, text), _sum(LCOV_BRANCHES_FOUND, text)
        ),
    }


def _measure(path: Path) -> dict[str, float]:
    """按报告格式读取行与分支覆盖率。

    Args: path。
    """
    if path.suffix == ".xml":
        return _from_cobertura(path)
    return _from_lcov(path)


def _baseline() -> dict[str, dict[str, float]]:
    """加载已记录的各套件覆盖率基线。"""
    if not BASELINE.is_file():
        return {}
    loaded: dict[str, dict[str, float]] = json.loads(read(BASELINE))
    return loaded


def _write(name: str, current: dict[str, float]) -> None:
    """写入或更新指定套件的覆盖率基线记录。

    Args: name, current。
    """
    data = _baseline()
    data[name] = current
    BASELINE.write_text(
        json.dumps(dict(sorted(data.items())), indent=2, ensure_ascii=False)
        + "\n",
        encoding="utf-8",
    )


def run() -> int:
    """执行覆盖率棘轮校验或更新基线记录。"""
    if len(sys.argv) < REQUIRED_ARGS:
        sys.stderr.write(
            "用法：check_coverage.py <名字> <报告文件> [--update]\n"
        )
        return 2
    name, report = sys.argv[1], Path(sys.argv[2])
    if not report.is_file():
        sys.stderr.write(f"找不到覆盖率报告：{report}\n")
        return 2
    current = _measure(report)
    if "--update" in sys.argv:
        _write(name, current)
        sys.stdout.write(f"{name} 基线已更新为 {current}\n")
        return 0
    return main(f"{name} 覆盖率棘轮", (lambda: _compare(name, current),))


def _compare(name: str, current: dict[str, float]) -> list[Violation]:
    """比较当前覆盖率与封顶后的基线并输出违规项。

    Args: name, current。
    """
    recorded = _baseline().get(name)
    sys.stdout.write(
        f"{name}：行 {current['lines']}%、分支 {current['branches']}%"
        f"（基线 {recorded or '未记录'}）\n"
    )
    if recorded is None:
        return [
            Violation(
                "覆盖率基线未记录",
                name,
                "跑一次 check_coverage.py <名字> <报告> --update 并提交基线",
            )
        ]
    floors = {
        kind: min(recorded[kind], CEILING[kind])
        for kind in ("lines", "branches")
    }
    return [
        Violation(
            "覆盖率不许低于基线（封顶后）",
            name,
            f"{kind} {current[kind]}% < {floors[kind]}%",
        )
        for kind in ("lines", "branches")
        if current[kind] + TOLERANCE < floors[kind]
    ]


if __name__ == "__main__":
    raise SystemExit(run())
