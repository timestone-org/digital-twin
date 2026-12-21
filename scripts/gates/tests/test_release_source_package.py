"""源码发布打包脚本与工作流的白名单边界、确定性及契约校验。"""

from __future__ import annotations

import hashlib
import os
import shutil
import stat
import subprocess
import tarfile
from pathlib import Path
from typing import cast
from zipfile import ZipFile

import ci.package_release_source as packager
import pytest
import yaml

ROOT = Path(__file__).resolve().parents[3]  # 仓库根目录
WORKFLOW = ROOT / ".github" / "workflows" / "release-source.yml"  # 发布工作流


def _git(repo_root: Path, *args: str) -> None:
    """在临时仓库中执行 git 命令。

    Args: repo_root, args。
    """
    git_executable = shutil.which("git")
    assert git_executable is not None
    subprocess.run(
        [git_executable, *args],
        cwd=repo_root,
        check=True,
        capture_output=True,
    )


def _init_temp_repo(repo_root: Path) -> None:
    """初始化用于打包测试的临时 Git 仓库并设置提交者信息。

    Args: repo_root。
    """
    _git(repo_root, "init", "-q")
    _git(repo_root, "config", "user.name", "Release Test")
    _git(repo_root, "config", "user.email", "release-test@example.invalid")


def _write_text(path: Path, content: str) -> None:
    """创建父目录并以 UTF-8 写入文本文件。

    Args: path, content。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def test_real_repository_selection_passes_boundary_audit() -> None:
    """验证真实仓库按白名单筛选后通过边界审计且无文档或代理文件混入。"""
    tracked = packager.list_tracked_files(ROOT)
    selected = [path for path in tracked if packager.should_include(path)]
    selected_set = set(selected)
    assert packager.audit_selected_paths(selected, require_full_repo=True) == []

    must_include = (
        ".env.example",
        ".env.template",
        ".gitignore",
        "docker/compose.yml",
        "docker/compose.without_ai.yml",
        "docker/nginx/nginx.conf.template",
        "scripts/pack_effect_plugin.py",
        "scripts/sql/hvac-source-views/create_views.sql",
        "server/uv.lock",
        "server/deploy/migrate.py",
        "server/services/ai-server/src/ai_assistant/apps/chat/skills/library/"
        "collect-inspect/SKILL.md",
        "server/services/ai-server/src/ai_assistant/apps/workflow/skills/"
        "analysis-workflow/SKILL.md",
        "server/services/ai-server/src/knowledge_server/apps/chat/skills/"
        "library/knowledge-retrieval/SKILL.md",
        "server/services/platform-server/seed-assets/assets.zip",
        "server/services/platform-server/nodetools/package-lock.json",
        "web/Dockerfile",
        "web/pnpm-lock.yaml",
        "web/patches/@umoteam__editor@11.1.1.patch",
        "web/packages/tokens/src/fonts/harmonyos-sans-sc/LICENSE.txt",
    )
    for expected in must_include:
        assert expected in selected_set

    must_exclude = (
        ".actrc",
        ".agents/skills/submit-changes/SKILL.md",
        ".github/workflows/ci.yml",
        ".github/workflows/release-source.yml",
        "AGENTS.md",
        "CONTEXT-MAP.md",
        "INSTRUCTION.md",
        "README.md",
        "docker/README.md",
        "docs/README.md",
        "docs/agents/ci-gates.md",
        "examples/photovoltaic-demo/dashboard.json",
        "postman/verify_bdm.py",
        "scripts/ai-harness.sh",
        "scripts/ci-local.sh",
        "scripts/gates/check_ci_hygiene.py",
        "scripts/sql/hvac-source-views/README.md",
        "server/lib/README.md",
        "server/services/auth-server/CONTEXT.md",
        "server/services/auth-server/README.md",
        "server/services/platform-server/seed-assets/SOURCES.md",
        "web/CONTEXT.md",
        "web/README.md",
        "web/docs/ICON_BUTTON_GUIDELINES.md",
        "web/e2e/playwright.config.ts",
        "web/packages/ui/.storybook/main.ts",
        "web/packages/ui/stories/DtButton.stories.ts",
        "web/vitest.config.ts",
    )
    for forbidden in must_exclude:
        assert forbidden not in selected_set


@pytest.mark.parametrize(
    "path",
    [
        "",
        "/etc/passwd",
        "../outside.py",
        ".env",
        ".env.local",
        "docker/.env",
        "server/.env.production",
        "CLAUDE.md",
        ".claude/settings.json",
        "docs/adr/0001-sample.md",
        "server/services/auth-server/docs/guide.txt",
        "server/services/auth-server/tests/unit/test_login.py",
        "server/services/ai-server/src/ai_assistant/README.md",
        "web/app/src/notes.md",
        "web/app/tests/unit/demo.spec.ts",
        "web/packages/ui/stories/Demo.stories.ts",
        "unknown-top-level/app.py",
    ],
)
def test_should_include_rejects_secrets_docs_and_unlisted_paths(
    path: str,
) -> None:
    """验证环境密钥、文档、代理目录、测试与未知顶层路径均被排除。

    Args: path。
    """
    assert not packager.should_include(path)


@pytest.mark.parametrize(
    "path",
    [
        ".env.example",
        ".env.template",
        ".gitignore",
        "docker/without_ai.env.example",
        "server/services/auth-server/.env.example",
        "server/services/ai-server/src/ai_assistant/apps/chat/skills/library/"
        "demo/SKILL.md",
        "server/services/ai-server/src/ai_assistant/apps/workflow/skills/"
        "demo/references/pattern.md",
        "server/services/ai-server/src/knowledge_server/apps/chat/skills/"
        "library/demo/SKILL.md",
        "web/app/.env.example",
    ],
)
def test_should_include_accepts_templates_and_runtime_skills(path: str) -> None:
    """验证环境模板与 AI 运行时内置技能文件被白名单保留。

    Args: path。
    """
    assert packager.should_include(path)


def test_build_release_packages_is_deterministic_and_preserves_modes(
    tmp_path: Path,
) -> None:
    """验证源码打包产物字节确定、保留脚本执行位并生成一致的校验和。

    Args: tmp_path。
    """
    repo_root = tmp_path / "repo"
    repo_root.mkdir()
    _init_temp_repo(repo_root)

    _write_text(repo_root / ".env.template", "KEY=value\n")
    _write_text(repo_root / "AGENTS.md", "agent rules\n")
    _write_text(repo_root / "docs/adr/0001.md", "adr\n")
    _write_text(repo_root / "docker/compose.yml", "services: {}\n")
    _write_text(repo_root / "docker/README.md", "docker docs\n")
    script_path = repo_root / "docker/minio/init-bucket.sh"
    _write_text(script_path, "#!/bin/sh\necho ok\n")
    script_path.chmod(0o755)
    _write_text(
        repo_root
        / "server/services/ai-server/src/ai_assistant/apps/chat/skills/library/"
        "demo/SKILL.md",
        "---\nname: demo\n---\n",
    )
    _write_text(
        repo_root / "server/services/auth-server/tests/unit/test_a.py",
        "def test_a(): assert True\n",
    )
    _write_text(repo_root / "web/app/src/main.ts", "export const ok = true\n")
    _git(repo_root, "add", ".")
    _git(repo_root, "commit", "-qm", "initial")

    _write_text(repo_root / ".env", "SECRET=do-not-pack\n")

    first_out = tmp_path / "out-first"
    second_out = tmp_path / "out-second"
    first = packager.build_release_packages(
        repo_root, first_out, "v1.2.3", require_full_repo=False
    )
    os.utime(repo_root / ".env.template", (1_800_000_000, 1_800_000_000))
    second = packager.build_release_packages(
        repo_root, second_out, "v1.2.3", require_full_repo=False
    )

    assert first.tarball.path.read_bytes() == second.tarball.path.read_bytes()
    assert first.zipball.path.read_bytes() == second.zipball.path.read_bytes()
    assert first.checksums.read_text(
        encoding="utf-8"
    ) == second.checksums.read_text(encoding="utf-8")

    expected_members = [
        "digital-twin-v1.2.3/.env.template",
        "digital-twin-v1.2.3/docker/compose.yml",
        "digital-twin-v1.2.3/docker/minio/init-bucket.sh",
        "digital-twin-v1.2.3/server/services/ai-server/src/ai_assistant/apps/"
        "chat/skills/library/demo/SKILL.md",
        "digital-twin-v1.2.3/web/app/src/main.ts",
    ]
    with tarfile.open(first.tarball.path, "r:gz") as tarball:
        tar_members = tarball.getmembers()
        assert [member.name for member in tar_members] == expected_members
        modes = {member.name: member.mode for member in tar_members}
        assert modes["digital-twin-v1.2.3/docker/minio/init-bucket.sh"] == 0o755
        assert modes["digital-twin-v1.2.3/.env.template"] == 0o644

    with ZipFile(first.zipball.path, "r") as zipball:
        assert zipball.namelist() == expected_members
        script_info = zipball.getinfo(
            "digital-twin-v1.2.3/docker/minio/init-bucket.sh"
        )
        assert stat.S_IMODE(script_info.external_attr >> 16) == 0o755

    tar_digest = hashlib.sha256(first.tarball.path.read_bytes()).hexdigest()
    zip_digest = hashlib.sha256(first.zipball.path.read_bytes()).hexdigest()
    assert first.checksums.read_text(encoding="utf-8").splitlines() == [
        f"{tar_digest}  digital-twin-v1.2.3-source.tar.gz",
        f"{zip_digest}  digital-twin-v1.2.3-source.zip",
    ]
    summary = packager.render_summary_markdown(first)
    assert "v1.2.3" in summary
    assert tar_digest in summary
    assert zip_digest in summary


@pytest.mark.parametrize("bad_version", ["", "../v1", "v1/2", "v1 2", "v1;id"])
def test_validate_version_rejects_unsafe_values(bad_version: str) -> None:
    """验证包含路径穿越、空白或非法字符的版本号被拒绝。

    Args: bad_version。
    """
    with pytest.raises(ValueError, match="非法的发布版本号"):
        packager.validate_version(bad_version)


def test_build_release_packages_rejects_tracked_symlinks(
    tmp_path: Path,
) -> None:
    """验证仓库中存在受跟踪符号链接时拒绝打包。

    Args: tmp_path。
    """
    repo_root = tmp_path / "repo"
    repo_root.mkdir()
    _init_temp_repo(repo_root)

    target = tmp_path / "outside-secret.txt"
    target.write_text("secret\n", encoding="utf-8")
    link = repo_root / "docker/leak.conf"
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(target)
    _git(repo_root, "add", ".")
    _git(repo_root, "commit", "-qm", "symlink")

    with pytest.raises(ValueError, match="符号链接"):
        packager.build_release_packages(
            repo_root, tmp_path / "out", "v1.0.0", require_full_repo=False
        )


def test_audit_selected_paths_reports_forbidden_and_missing_files() -> None:
    """验证边界审计能识别漏网的禁入项以及缺失的关键构建与技能文件。"""
    issues = packager.audit_selected_paths(
        [
            "docs/adr/0001.md",
            "AGENTS.md",
            ".env",
            "server/services/auth-server/tests/unit/test_a.py",
            "web/app/src/notes.md",
        ],
        require_full_repo=True,
    )
    joined = "\n".join(issues)
    assert "包含禁止的顶层目录文件" in joined
    assert "包含禁止的子目录文件" in joined
    assert "包含禁止的文档或代理文件" in joined
    assert "包含非模板环境文件" in joined
    assert "包含非运行时 Markdown 文档" in joined
    assert "缺少关键构建或部署文件" in joined
    assert "缺少 AI 运行时技能文件" in joined


def test_cli_main_writes_archives_and_summary_markdown(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """验证命令行入口按参数生成归档、校验和、Markdown 摘要与 JSON 输出。

    Args: tmp_path, capsys。
    """
    out_dir = tmp_path / "dist"
    summary_path = tmp_path / "summary.md"
    exit_code = packager.main(
        [
            "--version",
            "v1.0.0-rc.1",
            "--output-dir",
            str(out_dir),
            "--repo-root",
            str(ROOT),
            "--summary-markdown",
            str(summary_path),
        ]
    )
    assert exit_code == 0
    stdout = capsys.readouterr().out
    assert '"version": "v1.0.0-rc.1"' in stdout
    assert (out_dir / "digital-twin-v1.0.0-rc.1-source.tar.gz").is_file()
    assert (out_dir / "digital-twin-v1.0.0-rc.1-source.zip").is_file()
    assert (out_dir / "SHA256SUMS.txt").is_file()
    assert "## DigitalTwin 源码发布包 `v1.0.0-rc.1`" in summary_path.read_text(
        encoding="utf-8"
    )


def test_release_source_workflow_structure_and_triggers() -> None:
    """验证源码发布工作流在 v* 标签与手动触发下调用打包脚本并校验标签。"""
    parsed = cast(
        "dict[object, object]",
        yaml.safe_load(WORKFLOW.read_text(encoding="utf-8")),
    )
    triggers = cast("dict[str, object]", parsed[True])
    push_trigger = cast("dict[str, object]", triggers["push"])
    assert push_trigger["tags"] == ["v*"]
    assert "workflow_dispatch" in triggers
    assert parsed["permissions"] == {"contents": "write"}

    jobs = cast("dict[str, dict[str, object]]", parsed["jobs"])
    job = jobs["package-and-release"]
    assert job["runs-on"] == "ubuntu-24.04"

    raw_text = WORKFLOW.read_text(encoding="utf-8")
    assert "scripts/ci/package_release_source.py" in raw_text
    assert "sha256sum --check --strict SHA256SUMS.txt" in raw_text
    assert "--verify-tag" in raw_text


def test_web_dockerfile_sets_node_heap_limit_for_build() -> None:
    """验证前端镜像构建阶段显式提高 Node 堆内存上限以避免 vue-tsc 溢出。"""
    dockerfile = (ROOT / "web" / "Dockerfile").read_text(encoding="utf-8")
    assert "--max-old-space-size=" in dockerfile
    assert "NODE_OPTIONS=" in dockerfile
