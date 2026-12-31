#!/usr/bin/env python3
"""校验测试运行报告中的跳过项、异常、覆盖率漏测与外网访问。"""

from __future__ import annotations

import re
import sys
from pathlib import Path
from xml.etree import ElementTree

from _report import GateError, Violation, main, read

# 覆盖率漏测告警匹配模式
MODULE_NOT_IMPORTED = re.compile(r"module-not-imported|was never imported")
# 真实外网请求异常匹配模式
NETWORK_LEAK = re.compile(r"ConnectTimeout|NameResolutionError|Max retries")
REQUIRED_ARGS = 3  # 最少命令行参数个数


def _suites(path: Path) -> list[ElementTree.Element]:
    """获取 JUnit 报告中的全部测试套件节点。

    Args: path。
    """
    return list(read_junit(path).iter("testsuite"))


def read_junit(path: Path) -> ElementTree.Element:
    """读取并解析 UTF-8 JUnit 报告文档。

    Args: path。
    """
    if not path.is_file():
        raise GateError(f"JUnit 报告不存在：{path}")
    content = path.read_text(encoding="utf-8")
    if "<!DOCTYPE" in content.upper():
        raise ValueError(f"JUnit 报告包含文档类型声明：{path}")
    parser = ElementTree.XMLParser()
    parser.feed(content)
    return parser.close()


def _read_log(path: Path) -> str:
    """读取测试运行日志内容。

    Args: path。
    """
    if not path.is_file():
        raise GateError(f"测试日志不存在：{path}")
    return read(path)


def _count(path: Path, attribute: str) -> int:
    """汇总 JUnit 报告各测试套件的指定统计属性。

    Args: path, attribute。
    """
    return sum(int(suite.get(attribute, "0")) for suite in _suites(path))


def check_no_skipped_tests() -> list[Violation]:
    """校验测试报告不包含被跳过的用例。"""
    report = Path(sys.argv[1])
    skipped = _count(report, "skipped")
    if not skipped:
        return []
    names = [
        f"{case.get('classname')}::{case.get('name')}"
        for suite in _suites(report)
        for case in suite.iter("testcase")
        if case.find("skipped") is not None
    ]
    return [
        Violation(
            "CI 里不许有被跳过的用例",
            str(report),
            f"{skipped} 条：{'、'.join(names[:5])}",
        )
    ]


def check_no_errors() -> list[Violation]:
    """校验测试报告不包含收集或夹具错误。"""
    report = Path(sys.argv[1])
    errors = _count(report, "errors")
    if not errors:
        return []
    return [Violation("测试收集或夹具出错", str(report), f"{errors} 处")]


def check_coverage_measured_every_module() -> list[Violation]:
    """校验测试日志未出现覆盖率漏测模块提示。"""
    log = Path(sys.argv[2])
    match = MODULE_NOT_IMPORTED.search(_read_log(log))
    if match is None:
        return []
    return [
        Violation(
            "覆盖率统计漏了模块",
            str(log),
            f"{match.group(0)}；--cov= 要写点号模块名，不是路径",
        )
    ]


def check_no_real_network() -> list[Violation]:
    """校验测试日志未出现真实外网请求异常。"""
    log = Path(sys.argv[2])
    match = NETWORK_LEAK.search(_read_log(log))
    if match is None:
        return []
    return [
        Violation(
            "测试里出现了真实外网请求",
            str(log),
            f"{match.group(0)}；外部依赖用假件或本地容器",
        )
    ]


CHECKS = (  # 本门禁启用的全部检查项
    check_no_skipped_tests,
    check_no_errors,
    check_coverage_measured_every_module,
    check_no_real_network,
)


if __name__ == "__main__":
    if len(sys.argv) < REQUIRED_ARGS:
        sys.stderr.write("用法：check_pytest_run.py <junit.xml> <日志>\n")
        raise SystemExit(2)
    raise SystemExit(main("测试运行结果检查", CHECKS))
