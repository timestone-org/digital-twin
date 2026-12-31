"""标准库固定参数名的例外只适用于对应执行器替身。"""

import inspect
import tempfile
import unittest
from concurrent.futures import Executor
from pathlib import Path
from unittest.mock import patch

import check_python_naming as gate

import _report

EXECUTOR_TEST = (  # 允许保留标准库参数名的测试路径
    "server/services/platform-server/tests/unit/test_modeling_run_pool.py"
)
SHUTDOWN = (  # 模拟执行器关停方法源码片段
    "def shutdown(self, wait: bool = True, *, "
    "cancel_futures: bool = False) -> None:\n    pass\n"
)


class PythonNamingTests(unittest.TestCase):
    """固定参数、文件边界与普通布尔名的判定。"""

    def setUp(self) -> None:
        """创建临时目录并重绑定闸门仓库根。"""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        replacement = patch.object(_report, "ROOT", self.root)
        replacement.start()
        self.addCleanup(replacement.stop)

    def _check(self, relative: str, source: str) -> list[_report.Violation]:
        """写入测试文件并执行布尔命名检查。

        Args: relative, source。
        """
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source, encoding="utf-8")
        with patch.object(gate, "_all_python", return_value=[path]):
            return gate.check_boolean_names()

    def test_executor_shutdown_keeps_its_standard_keyword_names(self) -> None:
        """验证标准库执行器关停方法的参数名保持不变。"""
        assert list(inspect.signature(Executor.shutdown).parameters) == [
            "self",
            "wait",
            "cancel_futures",
        ]

    def test_executor_keywords_are_allowed_in_its_test_double(self) -> None:
        """验证对应测试替身文件允许使用执行器标准关键字参数名。"""
        assert self._check(EXECUTOR_TEST, SHUTDOWN) == []

    def test_executor_keywords_are_rejected_in_other_files(self) -> None:
        """验证其他文件使用相同的无前缀布尔参数会被拦截。"""
        found = self._check("apps/modeling/runtime.py", SHUTDOWN)
        assert [item.detail for item in found] == ["wait", "cancel_futures"]

    def test_other_booleans_in_the_same_file_still_require_prefixes(
        self,
    ) -> None:
        """验证豁免文件内其他布尔变量仍需符合命名规范。"""
        found = self._check(EXECUTOR_TEST, "closed: bool = False\n")
        assert [item.detail for item in found] == ["closed"]
