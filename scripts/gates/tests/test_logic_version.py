"""抽取逻辑版本闸回归：缺失目标提交、陈旧分支、回退版本号与本地工作区改动。"""

from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_logic_version as gate

import _report


def _git(repo: Path, *args: str) -> str:
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "test",
        "GIT_AUTHOR_EMAIL": "test@example.com",
        "GIT_COMMITTER_NAME": "test",
        "GIT_COMMITTER_EMAIL": "test@example.com",
    }
    completed = subprocess.run(
        ["git", *args],
        cwd=repo,
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )
    return completed.stdout.strip()


def _write_engine(repo: Path, *, version: int, rule_value: int) -> None:
    target = repo / gate.VERSION_FILE
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        f"LOGIC_VERSION = {version}\nRULE_VALUE = {rule_value}\n",
        encoding="utf-8",
    )


class LogicVersionGateTests(unittest.TestCase):
    """验证 BUG-329：缺 head、陈旧分支、非递增版本与未提交改动均闭环拦下。"""

    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        _git(self.repo, "init", "-b", "main")
        _write_engine(self.repo, version=5, rule_value=1)
        _git(self.repo, "add", ".")
        _git(self.repo, "commit", "-m", "base v5")
        self._root_patch = patch.object(_report, "ROOT", self.repo)
        self._gate_root_patch = patch.object(gate, "ROOT", self.repo)
        self._root_patch.start()
        self._gate_root_patch.start()
        self.addCleanup(self._root_patch.stop)
        self.addCleanup(self._gate_root_patch.stop)

    def _run_with_refs(
        self, base: str, head: str | None = None
    ) -> list[_report.Violation]:
        env = {"PR_BASE_REF": base}
        if head is not None:
            env["PR_HEAD_REF"] = head
        with (
            patch.dict(os.environ, env, clear=False),
            patch.object(gate.sys, "argv", ["check_logic_version.py"]),
        ):
            if head is None:
                os.environ.pop("PR_HEAD_REF", None)
            return gate.check_engine_change_bumps_version()

    def test_missing_head_ref_fails_closed(self) -> None:
        found = self._run_with_refs("main", "nonexistent-head-ref")
        assert [item.rule for item in found] == ["目标提交解析不了"]

    def test_stale_branch_cannot_bypass_via_main_version_bump(self) -> None:
        # 1. 从 v5 切出特性分支，改了判定逻辑但未升级版本
        _git(self.repo, "checkout", "-b", "feature")
        _write_engine(self.repo, version=5, rule_value=2)
        _git(self.repo, "commit", "-am", "feature change without bump")
        feature_sha = _git(self.repo, "rev-parse", "HEAD")

        # 2. main 随后把版本升到 v6（若用 tip-vs-tip 且 != 比较会误判放行）
        _git(self.repo, "checkout", "main")
        _write_engine(self.repo, version=6, rule_value=1)
        _git(self.repo, "commit", "-am", "main bump to v6")

        found = self._run_with_refs("main", feature_sha)
        assert len(found) == 1
        assert "LOGIC_VERSION" in found[0].rule

    def test_decrementing_version_fails_and_incrementing_passes(self) -> None:
        _git(self.repo, "checkout", "-b", "dec")
        _write_engine(self.repo, version=4, rule_value=2)
        _git(self.repo, "commit", "-am", "decrement version")
        dec_sha = _git(self.repo, "rev-parse", "HEAD")
        assert len(self._run_with_refs("main", dec_sha)) == 1

        _write_engine(self.repo, version=6, rule_value=2)
        _git(self.repo, "commit", "-am", "increment version")
        inc_sha = _git(self.repo, "rev-parse", "HEAD")
        assert self._run_with_refs("main", inc_sha) == []

    def test_uncommitted_worktree_edit_without_bump_fails_locally(self) -> None:
        _write_engine(self.repo, version=5, rule_value=9)
        found = self._run_with_refs("main", head=None)
        assert len(found) == 1
        assert "LOGIC_VERSION" in found[0].rule
