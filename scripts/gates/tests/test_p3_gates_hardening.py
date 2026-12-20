"""验证迁移、容器安全、前端清理及失败关闭等门禁加固契约。"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_ci_hygiene as ci_hygiene
import check_config_secrets as config_secrets
import check_docker_workspace as docker_workspace
import check_migrations as migrations
import check_pytest_run as pytest_run
import check_ts_style as ts_style
import pytest

import _report


class MigrationGateHardeningTests(unittest.TestCase):
    """验证锁超时必须位于升级调用链且存量表非并发索引均被拦截。"""

    def setUp(self) -> None:
        """创建临时目录并重绑定闸门仓库根。"""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        replacement = patch.object(_report, "ROOT", self.root)
        replacement.start()
        self.addCleanup(replacement.stop)

    def _write(self, source: str, name: str = "r_p3.py") -> Path:
        """写入测试用迁移脚本并返回路径。

        Args: source, name。
        """
        path = self.root / "versions" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source, encoding="utf-8")
        return path

    def test_lock_timeout_in_comment_or_downgrade_only_is_flagged(self) -> None:
        """验证仅存在于注释或回滚段的锁超时声明会被拦截。"""
        comment_only = self._write(
            "from alembic import op\n"
            "# SET lock_timeout = '3s'\n"
            "def upgrade() -> None:\n"
            "    op.execute('SELECT 1')\n"
            "def downgrade() -> None:\n"
            "    op.execute(\"SET lock_timeout = '3s'\")\n"
        )
        with patch.object(
            migrations, "_all_versions", return_value=[comment_only]
        ):
            found = migrations.check_upgrade_sets_lock_timeout()
        assert len(found) == 1

    def test_lock_timeout_in_upgrade_helper_passes(self) -> None:
        """验证在升级辅助函数中设置锁超时允许通过。"""
        helper_ok = self._write(
            "from alembic import op\n"
            "def _prepare() -> None:\n"
            "    op.execute(\"SET lock_timeout = '3s'\")\n"
            "def upgrade() -> None:\n"
            "    _prepare()\n"
            "def downgrade() -> None:\n"
            "    raise NotImplementedError\n"
        )
        with patch.object(
            migrations, "_all_versions", return_value=[helper_ok]
        ):
            assert migrations.check_upgrade_sets_lock_timeout() == []

    def test_non_concurrent_indexes_in_helper_kwarg_constant_raw_sql_flagged(
        self,
    ) -> None:
        """验证辅助函数、关键字参数及原生语句中的非并发索引均被拦截。"""
        migration = self._write(
            "from alembic import op\n"
            "TARGET = 'existing_tbl'\n"
            "def _add_idx() -> None:\n"
            "    op.create_index('ix_1', TARGET, ['a'])\n"
            "    op.create_index(\n"
            "        'ix_2', table_name='existing_tbl', columns=['b']\n"
            "    )\n"
            "    op.execute(f'CREATE INDEX ix_3 ON platform.{TARGET} (c)')\n"
            "def upgrade() -> None:\n"
            "    op.execute(\"SET lock_timeout = '3s'\")\n"
            "    _add_idx()\n"
            "def downgrade() -> None:\n"
            "    raise NotImplementedError\n"
        )
        with patch.object(
            migrations, "_all_versions", return_value=[migration]
        ):
            found = migrations.check_index_on_existing_table_is_concurrent()
        assert len(found) == 3

    def test_raw_sql_index_on_fresh_table_and_concurrent_index_pass(
        self,
    ) -> None:
        """验证新建表索引与并发索引允许通过检查。"""
        migration = self._write(
            "from alembic import op\n"
            "TABLE = 'brand_new'\n"
            "def upgrade() -> None:\n"
            "    op.execute(\"SET lock_timeout = '3s'\")\n"
            "    op.execute(f'CREATE TABLE platform.{TABLE} (id int)')\n"
            "    op.execute(f'CREATE INDEX ix_new ON platform.{TABLE} (id)')\n"
            "    op.execute(\n"
            "        'CREATE INDEX CONCURRENTLY ix_old ON platform.old (id)'\n"
            "    )\n"
            "def downgrade() -> None:\n"
            "    raise NotImplementedError\n"
        )
        with patch.object(
            migrations, "_all_versions", return_value=[migration]
        ):
            assert (
                migrations.check_index_on_existing_table_is_concurrent() == []
            )


class NonRootDockerTests(unittest.TestCase):
    """验证多阶段 Dockerfile 最终阶段的末条用户指令必须为非 root。"""

    def setUp(self) -> None:
        """创建临时目录并重绑定闸门仓库根。"""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for target, value in (
            (_report, self.root),
            (ci_hygiene, self.root),
        ):
            replacement = patch.object(target, "ROOT", value)
            replacement.start()
            self.addCleanup(replacement.stop)

    def _check(self, source: str) -> list[_report.Violation]:
        """对指定 Dockerfile 内容执行非 root 运行检查。

        Args: source。
        """
        path = self.root / "Dockerfile"
        path.write_text(source, encoding="utf-8")
        with patch.object(ci_hygiene, "_dockerfiles", return_value=[path]):
            return ci_hygiene.check_images_run_as_non_root()

    def test_rejects_root_final_stage_and_numeric_or_uppercase_root(
        self,
    ) -> None:
        """验证最终阶段为默认、数字或大写 root 用户时均被拦截。"""
        cases = (
            "FROM python:3.12 AS builder\n"
            "USER app\n"
            "FROM python:3.12 AS runtime\n",
            "FROM python:3.12\nUSER app\nUSER root\n",
            "FROM python:3.12\nUSER 0\n",
            "FROM python:3.12\nUSER 0:0\n",
            "FROM python:3.12\nUSER ROOT\n",
        )
        for dockerfile in cases:
            with self.subTest(dockerfile=dockerfile):
                assert len(self._check(dockerfile)) == 1

    def test_accepts_non_root_final_stage(self) -> None:
        """验证最终阶段切换为非 root 用户时允许通过。"""
        assert (
            self._check(
                "FROM python:3.12 AS builder\nUSER root\n"
                "FROM python:3.12 AS runtime\nUSER 10001:10001\n"
            )
            == []
        )


class TsStyleOwnedScopeTests(unittest.TestCase):
    """验证泛型、箭头组合式函数与状态模块均纳入卸载清理检查。"""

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

    def test_generic_arrow_and_state_leaks_are_caught(self) -> None:
        """验证泛型、箭头组合式函数与状态模块的资源泄漏均被检出。"""
        generic = self._write(
            "useGeneric.ts",
            "import { ref } from 'vue'\n"
            "export function useGeneric<T>(item: T) {\n"
            "  setTimeout(() => console.log(item), 100)\n"
            "  return ref(item)\n"
            "}\n",
        )
        arrow = self._write(
            "useArrow.ts",
            "import { ref } from 'vue'\n"
            "export const useArrow = () => {\n"
            "  setInterval(() => {}, 100)\n"
            "  return ref(0)\n"
            "}\n",
        )
        state_leak = self._write(
            "leakState.ts",
            "import { ref } from 'vue'\n"
            "export function start() {\n"
            "  setTimeout(() => {}, 100)\n"
            "  return ref(0)\n"
            "}\n",
        )
        state_clean = self._write(
            "cleanState.ts",
            "import { ref } from 'vue'\n"
            "let timer: number | null = null\n"
            "export function start() {\n"
            "  timer = setTimeout(() => {}, 100)\n"
            "  return ref(0)\n"
            "}\n"
            "export function stopClean() {\n"
            "  if (timer !== null) clearTimeout(timer)\n"
            "}\n",
        )
        with patch.object(
            ts_style,
            "web_sources",
            return_value=[generic, arrow, state_leak, state_clean],
        ):
            found = ts_style.check_unmount_cleans_up()
        assert sorted(item.where for item in found) == [
            "web/app/src/scripts/leakState.ts",
            "web/app/src/scripts/useArrow.ts",
            "web/app/src/scripts/useGeneric.ts",
        ]


class FailClosedGatesTests(unittest.TestCase):
    """验证缺日志失败关闭、跨目录执行、后缀配置检查与退出清理保障。"""

    def test_check_pytest_run_fails_closed_when_log_or_junit_missing(
        self,
    ) -> None:
        """验证测试运行闸门在日志或报告缺失时按失败关闭抛出异常。"""
        with tempfile.TemporaryDirectory() as directory:
            junit = Path(directory) / "junit.xml"
            junit.write_text("<testsuite tests='1'/>", encoding="utf-8")
            missing_log = Path(directory) / "missing.log"
            missing_junit = Path(directory) / "missing.xml"
            with patch.object(sys, "argv", ["p", str(junit), str(missing_log)]):
                with pytest.raises(_report.GateError):
                    pytest_run.check_coverage_measured_every_module()
                with pytest.raises(_report.GateError):
                    pytest_run.check_no_real_network()
            with pytest.raises(_report.GateError):
                pytest_run.read_junit(missing_junit)

    def test_docker_workspace_works_outside_repo_root(self) -> None:
        """验证工作区镜像检查在仓库外工作目录下仍可正常运行。"""
        original = Path.cwd()
        with tempfile.TemporaryDirectory() as outside:
            os.chdir(outside)
            try:
                real_read = docker_workspace.read

                def fake_read(path: Path) -> str:
                    """返回空 Dockerfile 内容以触发成员缺失检测。

                    Args: path。
                    """
                    return "" if path.name == "Dockerfile" else real_read(path)

                with patch.object(
                    docker_workspace, "read", side_effect=fake_read
                ):
                    violations = (
                        docker_workspace.check_dockerfile_copies_every_member_it_needs()
                    )
            finally:
                os.chdir(original)
        assert violations

    def test_config_secrets_checks_suffixed_settings_modules(self) -> None:
        """验证密钥无默认值检查覆盖带后缀的配置模块。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "migration_settings.py"
            path.write_text(
                "class MigrationSettings:\n"
                '    postgres_password: str = "hardcoded_secret"\n',
                encoding="utf-8",
            )
            with (
                patch.object(_report, "ROOT", root),
                patch.object(
                    config_secrets, "python_sources", return_value=[path]
                ),
            ):
                found = config_secrets.check_secrets_have_no_default()
            assert len(found) == 1
            assert "postgres_password" in found[0].detail

    def test_ai_harness_stop_fixtures_stops_database_even_if_redis_stop_fails(
        self,
    ) -> None:
        """验证夹具停止逻辑在缓存停止失败后仍继续停止数据库。"""
        harness = _report.ROOT / "scripts" / "ai-harness.sh"
        text = harness.read_text(encoding="utf-8")
        start = text.index("stop_fixtures() {")
        end = text.index("\n}\n", start) + 3
        func_source = text[start:end]
        with tempfile.TemporaryDirectory() as directory:
            call_log = Path(directory) / "calls.log"
            script = (
                "set -euo pipefail\n"
                f"{func_source}\n"
                "redis=redis-id\n"
                "database=pg-id\n"
                f'log_file="{call_log}"\n'
                'docker() { echo "CALLED:$*" >> "$log_file"; '
                '[[ "$2" != "redis-id" ]]; }\n'
                "trap stop_fixtures EXIT\n"
                "exit 42\n"
            )
            completed = subprocess.run(
                ["bash", "-c", script],
                capture_output=True,
                text=True,
                check=False,
            )
            assert completed.returncode == 42
            logged = call_log.read_text(encoding="utf-8")
            assert "CALLED:stop redis-id" in logged
            assert "CALLED:stop pg-id" in logged


if __name__ == "__main__":
    unittest.main()
