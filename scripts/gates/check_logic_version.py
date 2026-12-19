#!/usr/bin/env python3
"""抽取、范围或季节判定变化时必须升级 LOGIC_VERSION。

配置指纹不包含源码；版本闸避免代码语义变化后继续使用旧标签。
"""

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

_SERVICES = "server/services/platform-server/src/platform_server"
_ENGINE_DIR = f"{_SERVICES}/apps/hvac/services"
# 事件、帧、范围与季节的判定口径
ENGINE_FILES = (
    f"{_ENGINE_DIR}/ac_startup_rules.py",
    f"{_ENGINE_DIR}/ac_startup_frames.py",
    f"{_SERVICES}/apps/hvac/rooms.py",
    f"{_SERVICES}/apps/hvac/seasons.py",
)
# 常量定义在判定状态机那一份里
VERSION_FILE = ENGINE_FILES[0]
VERSION = re.compile(r"^LOGIC_VERSION\s*=\s*(\d+)\s*$", re.M)
_HEAD_ARG_COUNT = 3

_BUMP = (
    f"把 {VERSION_FILE} 里的 LOGIC_VERSION +1"
    "（docs/AC_STARTUP_DESIGN.md §5）。"
    "⚠ +1 之后已有批次会全部判为过期，页面上提醒重新抽取——"
    "所以只有判定口径真的变了才 +1"
)


def _version(source: str) -> int | None:
    """从源码里读出 `LOGIC_VERSION` 的取值，读不出给 None。

    Args: source。
    """
    found = VERSION.search(source)
    return int(found.group(1)) if found else None


def check_logic_version_is_readable() -> list[Violation]:
    """`LOGIC_VERSION = <整数>` 必须在原处，且这条闸读得懂它。

    ⚠ 读不出取值时这条闸的表现是从此长绿，那比没有闸更糟——它坏的方式
    正是「一直绿」（docs/agents/ci-gates.md §3）。
    """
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
    """未显式指定目标提交时（本地快闸），纳入工作区未提交修改。"""
    return len(sys.argv) < _HEAD_ARG_COUNT and "PR_HEAD_REF" not in os.environ


def _target_source(head: str, path: str, *, use_worktree: bool) -> str | None:
    """目标侧的文件原文；本地模式读工作区，显式指定提交时读该提交。

    Args: head, path, use_worktree。
    """
    if use_worktree:
        target = ROOT / path
        return read(target) if target.is_file() else None
    return file_at(head, path)


def _code_at(ref: str, path: str) -> str | None:
    """某个提交里这份文件去掉注释之后的代码；那时还没有它就给 None。

    Args: ref, path。
    """
    source = file_at(ref, path)
    return None if source is None else strip_python_comments(source)


def _target_code(head: str, path: str, *, use_worktree: bool) -> str | None:
    """目标侧去掉注释之后的代码。

    Args: head, path, use_worktree。
    """
    source = _target_source(head, path, use_worktree=use_worktree)
    return None if source is None else strip_python_comments(source)


def _changed_engine_files(
    anchor: str, head: str, *, use_worktree: bool
) -> list[str]:
    """相对共同祖先代码真的不一样的引擎文件；只改注释的不算。

    Args: anchor, head, use_worktree。
    """
    return [
        path
        for path in ENGINE_FILES
        if _code_at(anchor, path)
        != _target_code(head, path, use_worktree=use_worktree)
    ]


def _resolve_anchor(base: str, head: str) -> tuple[str | None, list[Violation]]:
    """校验基线与目标提交并求出共同祖先。Args: base, head。"""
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
    """改了抽取引擎的这次改动，必须把 `LOGIC_VERSION` 严格递增。"""
    base, head = diff_base(), diff_head()
    anchor, errors = _resolve_anchor(base, head)
    if anchor is None:
        return errors
    use_worktree = _uses_worktree()
    before = file_at(anchor, VERSION_FILE)
    if before is None:
        # 基线里还没有这个引擎：这次是把它整个加进来，没有可比的旧口径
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


CHECKS = (
    check_logic_version_is_readable,
    check_engine_change_bumps_version,
)


if __name__ == "__main__":
    raise SystemExit(main("抽取逻辑版本检查", CHECKS))
