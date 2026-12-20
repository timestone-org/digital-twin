#!/usr/bin/env python3
"""校验 HVAC 抽取判定逻辑变更时同步递增 LOGIC_VERSION。"""

from __future__ import annotations

import os
import re
import sys

from _report import (
    ROOT,
    Violation,
    diff_base,
    diff_head,
    diff_range,
    file_at,
    git,
    main,
    read,
    ref_exists,
    strip_python_comments,
)

# platform-server 源码根目录相对路径
_SERVICES = "server/services/platform-server/src/platform_server"
_ENGINE_DIR = f"{_SERVICES}/apps/hvac/services"  # HVAC 判定引擎目录
ENGINE_FILES = (  # 受版本约束的抽取判定源文件清单
    f"{_ENGINE_DIR}/ac_startup_rules.py",
    f"{_ENGINE_DIR}/ac_startup_frames.py",
    f"{_SERVICES}/apps/hvac/rooms.py",
    f"{_SERVICES}/apps/hvac/seasons.py",
)
VERSION_FILE = ENGINE_FILES[0]  # 声明 LOGIC_VERSION 的主文件
# 模块顶层 LOGIC_VERSION 赋值匹配模式
VERSION = re.compile(r"^LOGIC_VERSION\s*=\s*(\d+)\s*$", re.M)
_HEAD_ARG_COUNT = 3  # 显式传入目标提交所需的最小参数数

_BUMP = (  # 违规时提示的版本递增说明文案
    f"把 {VERSION_FILE} 里的 LOGIC_VERSION +1"
    "（docs/AC_STARTUP_DESIGN.md §5）。"
    "⚠ +1 之后已有批次会全部判为过期，页面上提醒重新抽取——"
    "所以只有判定口径真的变了才 +1"
)


def _version(source: str) -> int | None:
    """从源码文本中提取 LOGIC_VERSION 整数值。

    Args: source。
    """
    found = VERSION.search(source)
    return int(found.group(1)) if found else None


def check_logic_version_is_readable() -> list[Violation]:
    """校验 LOGIC_VERSION 常量存在且可解析为整数。"""
    path = ROOT / VERSION_FILE
    source = read(path) if path.is_file() else ""
    if _version(source) is not None:
        return []
    return [
        Violation(
            "闸门读不到 LOGIC_VERSION",
            VERSION_FILE,
            "必须是模块顶层的 `LOGIC_VERSION = <整数>`；换了写法这条闸就长绿",
        )
    ]


def _uses_worktree() -> bool:
    """判断当前是否应纳入工作区未提交修改参与比较。"""
    return len(sys.argv) < _HEAD_ARG_COUNT and "PR_HEAD_REF" not in os.environ


def _target_source(head: str, path: str, *, use_worktree: bool) -> str | None:
    """读取目标侧文件原文。

    Args: head, path, use_worktree。
    """
    if use_worktree:
        target = ROOT / path
        return read(target) if target.is_file() else None
    return file_at(head, path)


def _code_at(ref: str, path: str) -> str | None:
    """读取指定提交中剥离注释后的源码文本。

    Args: ref, path。
    """
    source = file_at(ref, path)
    return None if source is None else strip_python_comments(source)


def _target_code(head: str, path: str, *, use_worktree: bool) -> str | None:
    """读取目标侧剥离注释后的源码文本。

    Args: head, path, use_worktree。
    """
    source = _target_source(head, path, use_worktree=use_worktree)
    return None if source is None else strip_python_comments(source)


def _changed_engine_files(
    anchor: str, head: str, *, use_worktree: bool
) -> list[str]:
    """列出相对基线提交发生非注释代码变更的引擎文件。

    Args: anchor, head, use_worktree。
    """
    return [
        path
        for path in ENGINE_FILES
        if _code_at(anchor, path)
        != _target_code(head, path, use_worktree=use_worktree)
    ]


def _resolve_anchor(base: str, head: str) -> tuple[str | None, list[Violation]]:
    """校验比较引用并确定共同祖先提交。

    Args: base, head。
    """
    if not ref_exists(base):
        return None, [
            Violation(
                "比较基线解析不了",
                base,
                "先 `git fetch origin <目标分支>`；"
                "基线取不到时 git diff 只给空输出，这条闸会长绿",
            )
        ]
    if not ref_exists(head):
        return None, [
            Violation(
                "目标提交解析不了",
                head,
                "目标引用不存在时不能默认放行，请检查 PR_HEAD_REF 或命令行参数",
            )
        ]
    anchor = git("merge-base", base, head)
    if not anchor:
        return None, [
            Violation(
                "无法确定公共祖先",
                diff_range(),
                "请确保目标分支与当前提交存在共同提交历史（fetch-depth: 0）",
            )
        ]
    return anchor, []


def check_engine_change_bumps_version() -> list[Violation]:
    """校验引擎逻辑变更时 LOGIC_VERSION 严格递增。"""
    base, head = diff_base(), diff_head()
    anchor, errors = _resolve_anchor(base, head)
    if anchor is None:
        return errors
    use_worktree = _uses_worktree()
    before = file_at(anchor, VERSION_FILE)
    if before is None:
        return []
    after = _target_source(head, VERSION_FILE, use_worktree=use_worktree)
    if after is None:
        return [
            Violation(
                "抽取引擎版本文件缺失",
                VERSION_FILE,
                "目标侧读不到 VERSION_FILE，拒绝默认放行",
            )
        ]
    touched = _changed_engine_files(anchor, head, use_worktree=use_worktree)
    before_version = _version(before)
    after_version = _version(after)
    if not touched or (
        before_version is not None
        and after_version is not None
        and after_version > before_version
    ):
        return []
    return [
        Violation(
            "改了抽取引擎却没递增 LOGIC_VERSION",
            f"{diff_range()}：{'、'.join(touched)}",
            _BUMP,
        )
    ]


CHECKS = (  # 本门禁启用的全部检查项
    check_logic_version_is_readable,
    check_engine_change_bumps_version,
)


if __name__ == "__main__":
    raise SystemExit(main("抽取逻辑版本检查", CHECKS))
