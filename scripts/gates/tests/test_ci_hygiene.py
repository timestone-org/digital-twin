"""镜像版本闸区分外部镜像与 Dockerfile 的本地构建阶段。"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_ci_hygiene as gate

import _report


class ImagePinningTests(unittest.TestCase):
    """构建平台选项、阶段别名与镜像版本的判定。"""

    def setUp(self) -> None:
        """初始化临时仓库根目录并重定向门禁检查依赖。"""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        replacements = (
            patch.object(_report, "ROOT", self.root),
            patch.object(gate, "ROOT", self.root),
            patch.object(gate, "ACTIONS", self.root / ".github" / "actions"),
            patch.object(gate, "_workflows", return_value=[]),
            patch.object(gate, "_compose_files", return_value=[]),
        )
        for replacement in replacements:
            replacement.start()
            self.addCleanup(replacement.stop)

    def _check(self, source: str) -> list[_report.Violation]:
        """对指定 Dockerfile 内容执行镜像版本固定检查。

        Args: source。
        """
        path = self.root / "Dockerfile"
        path.write_text(source, encoding="utf-8")
        with patch.object(gate, "_dockerfiles", return_value=[path]):
            return gate.check_no_latest_tag()

    def test_pinned_images_accept_platform_options(self) -> None:
        """验证带平台选项的固定版本镜像通过检查。"""
        assert (
            self._check(
                "FROM --platform=$BUILDPLATFORM golang:1.27.3 AS go-builder\n"
                "FROM --platform=linux/amd64 alpine:3.22 AS runtime\n"
            )
            == []
        )

    def test_declared_stages_can_be_used_as_base_images(self) -> None:
        """验证已声明的本地构建阶段可作为后续阶段基础镜像。"""
        assert (
            self._check(
                "FROM golang:1.27.3 AS go-builder\n"
                "FROM go-builder AS compile\n"
                "FROM alpine:3.22 AS runtime\n"
                "FROM runtime\n"
            )
            == []
        )

    def test_stage_keywords_and_references_are_case_insensitive(self) -> None:
        """验证构建阶段关键字与别名引用大小写不敏感。"""
        assert (
            self._check(
                "from --platform=$BUILDPLATFORM golang:1.27.3 as Builder\n"
                "FROM --platform=linux/amd64 builder\n"
            )
            == []
        )

    def test_platform_options_do_not_hide_unpinned_external_images(
        self,
    ) -> None:
        """验证平台选项不会遮蔽未固定版本的外部镜像。"""
        violations = self._check(
            "FROM --platform=$BUILDPLATFORM golang:latest AS go-builder\n"
            "FROM --platform=linux/amd64 alpine\n"
        )
        assert [item.detail for item in violations] == [
            "golang:latest",
            "alpine",
        ]

    def test_alias_does_not_pin_its_own_unpinned_image(self) -> None:
        """验证阶段别名不能使自身的未固定基础镜像通过检查。"""
        violations = self._check("FROM alpine AS alpine\nFROM alpine\n")
        assert [item.detail for item in violations] == ["alpine"]

    def test_alias_must_be_declared_before_use(self) -> None:
        """验证阶段别名必须先声明后引用。"""
        violations = self._check("FROM runtime\nFROM alpine:3.22 AS runtime\n")
        assert [item.detail for item in violations] == ["runtime"]

    def test_stage_aliases_are_scoped_to_their_dockerfile(self) -> None:
        """验证阶段别名作用域限定在当前 Dockerfile 内。"""
        first = self.root / "Dockerfile.first"
        first.write_text("FROM alpine:3.22 AS runtime\n", encoding="utf-8")
        second = self.root / "Dockerfile.second"
        second.write_text("FROM runtime\n", encoding="utf-8")
        with patch.object(gate, "_dockerfiles", return_value=[first, second]):
            violations = gate.check_no_latest_tag()
        assert [item.where for item in violations] == ["Dockerfile.second:1"]

    def test_tagged_stage_name_still_denotes_an_external_image(self) -> None:
        """验证带标签的同名引用仍按外部镜像进行检查。"""
        violations = self._check(
            "FROM alpine:3.22 AS runtime\nFROM runtime:latest\n"
        )
        assert [item.detail for item in violations] == ["runtime:latest"]

    def test_digest_does_not_allow_a_latest_tag(self) -> None:
        """验证即使附带摘要也不能使用 latest 标签。"""
        digest = "a" * 64
        violations = self._check(
            f"FROM --platform=$BUILDPLATFORM alpine:latest@sha256:{digest}\n"
        )
        assert [item.detail for item in violations] == ["alpine:latest"]

    def test_yaml_images_keep_version_and_latest_checks(self) -> None:
        """验证 Compose YAML 中的镜像同样受版本与 latest 约束。"""
        path = self.root / "compose.yml"
        path.write_text(
            "services:\n"
            "  stable:\n    image: redis:8.10.3-alpine\n"
            "  moving:\n    image: redis:latest\n"
            "  unversioned:\n    image: redis\n",
            encoding="utf-8",
        )
        with (
            patch.object(gate, "_dockerfiles", return_value=[]),
            patch.object(gate, "_compose_files", return_value=[path]),
        ):
            violations = gate.check_no_latest_tag()
        assert [item.detail for item in violations] == ["redis:latest", "redis"]

    def test_composite_actions_enforce_sha_pinning_and_no_retries(self) -> None:
        """验证复合 Action 强制 SHA 固定且禁止忽略失败。"""
        action = self.root / ".github" / "actions" / "sample" / "action.yml"
        action.parent.mkdir(parents=True)
        action.write_text(
            "runs:\n"
            "  using: composite\n"
            "  steps:\n"
            "    - uses: actions/setup-node@v7\n"
            "      continue-on-error: true\n",
            encoding="utf-8",
        )
        with (
            patch.object(
                gate, "WORKFLOWS", self.root / ".github" / "workflows"
            ),
            patch.object(gate, "ACTIONS", self.root / ".github" / "actions"),
        ):
            pin_violations = gate.check_actions_are_pinned_by_sha()
            retry_violations = gate.check_ci_has_no_retries()
        assert len(pin_violations) == 1
        assert "actions/setup-node@v7" in pin_violations[0].detail
        assert len(retry_violations) == 1
        assert "continue-on-error: true" in retry_violations[0].detail

    def test_dockerfiles_skip_gitignored_directories(self) -> None:
        """验证 Dockerfile 检查会跳过已被忽略的目录。"""
        ignored = self.root / "docker/.env.deployments/snap/Dockerfile"
        ignored.parent.mkdir(parents=True)
        ignored.write_text("FROM alpine:latest\n", encoding="utf-8")
        tracked = self.root / "server/services/auth-server/Dockerfile"
        tracked.parent.mkdir(parents=True)
        tracked.write_text("FROM python:3.12-slim\n", encoding="utf-8")
        listing = "server/services/auth-server/Dockerfile\n"
        with patch.object(gate, "run_git", return_value=listing):
            assert gate.check_no_latest_tag() == []
        tracked.write_text("FROM python:latest\n", encoding="utf-8")
        with patch.object(gate, "run_git", return_value=listing):
            violations = gate.check_no_latest_tag()
        assert [item.where for item in violations] == [
            "server/services/auth-server/Dockerfile:1"
        ]

    def test_lockfile_guard_includes_platform_nodetools_lockfile(self) -> None:
        """验证锁文件守卫包含 platform nodetools 的锁文件。"""
        assert (
            "server/services/platform-server/nodetools/package-lock.json"
            in gate.LOCKFILES
        )


if __name__ == "__main__":
    unittest.main()
