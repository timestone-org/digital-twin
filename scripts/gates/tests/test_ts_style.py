"""组合式函数的行数上限也要管住「薄壳 use*.ts + 厚 *State.ts」的拆法。"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_ts_style as gate

import _report

VUE_IMPORT = "import { ref, watch } from 'vue'\n"  # 测试用前端框架导入片段


class ComposableStateSizeTests(unittest.TestCase):
    """`*State.ts` 里装着组合式函数的状态与逻辑，与 `use*.ts` 同一上限。"""

    def setUp(self) -> None:
        """创建临时目录并重绑定闸门仓库根。"""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        replacement = patch.object(_report, "ROOT", self.root)
        replacement.start()
        self.addCleanup(replacement.stop)

    def _write(self, name: str, source: str) -> Path:
        """写入测试用脚本文件并返回路径。

        Args: name, source。
        """
        path = self.root / "web" / "app" / "src" / "scripts" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source, encoding="utf-8")
        return path

    def _check(self, *paths: Path) -> list[_report.Violation]:
        """对指定文件集合执行组件与组合式脚本行数检查。

        Args: paths。
        """
        with patch.object(gate, "web_sources", return_value=list(paths)):
            return gate.check_component_size()

    def test_oversized_state_file_is_flagged(self) -> None:
        """验证超限且依赖框架的状态模块会被拦截。"""
        path = self._write(
            "pageState.ts",
            VUE_IMPORT + "x\n" * (gate.MAX_COMPOSABLE_LINES + 20),
        )
        found = self._check(path)
        assert [item.where for item in found] == [
            "web/app/src/scripts/pageState.ts"
        ]

    def test_state_file_without_vue_is_plain_logic(self) -> None:
        """验证不依赖框架的状态模块按普通逻辑放行。"""
        path = self._write(
            "edgeState.ts", "x\n" * (gate.MAX_COMPOSABLE_LINES + 20)
        )
        assert self._check(path) == []

    def test_small_state_file_passes(self) -> None:
        """验证行数未超限的状态模块允许通过。"""
        path = self._write("pageState.ts", VUE_IMPORT + "x\n" * 10)
        assert self._check(path) == []


class RepositoryStateDebtTests(unittest.TestCase):
    """真仓上的存量超限文件只能靠登记过的欠账表放行。"""

    def test_every_debt_entry_is_caught_without_the_debt_table(self) -> None:
        """验证移除欠账表后每条存量条目都会触发超限违规。"""
        with patch.object(gate, "OVERSIZED_STATE_DEBT", frozenset[str]()):
            found = {item.where for item in gate.check_component_size()}
        assert gate.OVERSIZED_STATE_DEBT - found == set()

    def test_debt_entries_still_exceed_the_limit(self) -> None:
        """验证仓库欠账表中的所有条目当前仍处于超限状态。"""
        assert gate.check_state_debt_is_current() == []

    def test_stale_debt_entry_is_flagged(self) -> None:
        """验证不再超限或不存在的陈旧欠账条目会被检出。"""
        stale = "web/app/src/pages/Gone/scripts/goneState.ts"
        with patch.object(gate, "OVERSIZED_STATE_DEBT", frozenset({stale})):
            found = gate.check_state_debt_is_current()
        assert [item.where for item in found] == [stale]


if __name__ == "__main__":
    unittest.main()
