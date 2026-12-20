"""lib 零项目名词：每一个上过线的业务模块名都要被拦下。"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_structure_python as gate

import _report


class LibProjectNounTests(unittest.TestCase):
    """lib 源码里出现业务模块名即失败，连文档串也算。"""

    def setUp(self) -> None:
        """创建临时目录并重绑定闸门仓库根。"""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        replacement = patch.object(_report, "ROOT", self.root)
        replacement.start()
        self.addCleanup(replacement.stop)

    def _check(self, line: str) -> list[_report.Violation]:
        """以指定文档串文本执行基础库零项目名词检查。

        Args: line。
        """
        path = self.root / "lib" / "vectors.py"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f'"""{line}"""\n', encoding="utf-8")
        with patch.object(gate, "_python", return_value=[path]):
            return gate.check_lib_has_no_project_nouns()

    def test_assistant_and_knowledge_nouns_are_flagged(self) -> None:
        """验证业务模块中英文名词均被检出违规。"""
        for line in (
            "助手的长期记忆",
            "知识库的回退档索引",
            "used by the Assistant",
            "knowledge chunks",
        ):
            with self.subTest(line=line):
                assert len(self._check(line)) == 1

    def test_neutral_line_passes(self) -> None:
        """验证不含业务名词的通用描述允许通过。"""
        assert self._check("把向量压成字节存进 bytea、取回来算余弦") == []

    def test_acknowledge_is_not_a_project_noun(self) -> None:
        """验证包含子串的普通英文词汇不会被误判。"""
        assert self._check("entries are acknowledged with XACK") == []


class ServiceOwnershipTests(unittest.TestCase):
    """同一服务的代码包可协作，存储仍由所属功能独占。"""

    def setUp(self) -> None:
        """创建临时目录并重绑定闸门仓库根。"""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        replacement = patch.object(_report, "ROOT", self.root)
        replacement.start()
        self.addCleanup(replacement.stop)

    def _write(self, path: Path, source: str) -> Path:
        """写入测试源码文件并返回其路径。

        Args: path, source。
        """
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source, encoding="utf-8")
        return path

    def test_service_relationship_uses_workspace_directory(self) -> None:
        """验证跨服务导入检查按工作区目录判定服务归属。"""
        ai = self.root / "ai-server" / "src"
        platform = self.root / "platform-server" / "src" / "platform_server"
        path = self._write(
            ai / "ai_assistant" / "worker.py",
            "from ai_server import model_runtime\n"
            "from platform_server import app\n",
        )
        with patch.object(
            gate,
            "_service_packages",
            return_value={
                "ai_assistant": path.parent,
                "ai_server": ai / "ai_server",
                "platform_server": platform,
            },
        ):
            violations = gate.check_services_do_not_import_each_other()
        assert [item.detail for item in violations] == ["platform_server"]

    def test_ai_features_keep_persistence_private(self) -> None:
        """验证同服务内不同功能禁止直接导入对方持久化模型。"""
        ai = self.root / "ai-server" / "src"
        path = self._write(
            ai / "ai_assistant" / "routes.py",
            "from knowledge_server.apps.knowledge import models, services\n",
        )
        with patch.object(
            gate,
            "_service_packages",
            return_value={"ai_assistant": path.parent},
        ):
            violations = gate.check_ai_features_do_not_share_persistence()
        assert [item.detail for item in violations] == [
            "knowledge_server.apps.knowledge.models"
        ]

    def test_ai_migration_chains_each_enforce_schema_ownership(self) -> None:
        """验证各自迁移链均不得跨界操作对方的数据库模式。"""
        ai = self.root / "ai-server"
        assistant = ai / "assistant" / "migrations" / "versions"
        knowledge = ai / "knowledge" / "migrations" / "versions"
        self._write(
            assistant / "001.py",
            'op.execute("ALTER TABLE knowledge.docs ADD COLUMN id INT")\n',
        )
        self._write(
            knowledge / "001.py",
            'op.drop_table("docs", schema="assistant")\n',
        )
        with patch.object(_report, "service_dirs", return_value=[ai]):
            violations = gate.check_migrations_touch_one_schema_only()
        assert [item.detail for item in violations] == [
            "knowledge",
            "assistant",
        ]


if __name__ == "__main__":
    unittest.main()
