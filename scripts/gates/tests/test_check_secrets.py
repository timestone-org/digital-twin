"""机密扫描本地闸门：与 ci.yml 钉死版本、校验摘要及工作树扫描一致。"""

from __future__ import annotations

import hashlib
import subprocess
import tarfile
from pathlib import Path
from unittest.mock import patch

import check_secrets
import pytest

from _report import GateError


def test_configured_version_matches_ci_workflow() -> None:
    """验证门禁配置版本与主干 CI 工作流一致。"""
    version = check_secrets.configured_version()
    assert version
    workflow = check_secrets.WORKFLOW.read_text(encoding="utf-8")
    assert f"version={version}" in workflow


def test_resolve_binary_honors_override_and_rejects_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证工具路径支持覆盖并在目标缺失时报错。

    Args: tmp_path, monkeypatch。
    """
    executable = tmp_path / "gitleaks"
    executable.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    executable.chmod(0o755)
    monkeypatch.setenv("GITLEAKS_BIN", str(executable))
    assert check_secrets.resolve_binary() == executable

    monkeypatch.setenv("GITLEAKS_BIN", str(tmp_path / "missing"))
    with pytest.raises(GateError, match="GITLEAKS_BIN 不可执行"):
        check_secrets.resolve_binary()


def test_resolve_binary_downloads_verifies_sha256_and_caches(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证下载工具时会校验摘要并缓存，校验失败时拒收。

    Args: tmp_path, monkeypatch。
    """
    payload = b"#!/bin/sh\nexit 0\n"
    archive_source = tmp_path / "archive.tar.gz"
    binary_file = tmp_path / "gitleaks"
    binary_file.write_bytes(payload)
    with tarfile.open(archive_source, "w:gz") as bundle:
        bundle.add(binary_file, arcname="gitleaks")
    digest = hashlib.sha256(archive_source.read_bytes()).hexdigest()
    asset = "gitleaks_8.28.0_linux_x64.tar.gz"

    def fake_asset(_version: str) -> str:
        """返回固定的模拟归档文件名。

        Args: _version。
        """
        return asset

    def fake_download(url: str, destination: Path) -> None:
        """按请求路径写入校验文件或模拟归档包。

        Args: url, destination。
        """
        if url.endswith("checksums.txt"):
            destination.write_text(f"{digest}  {asset}\n", encoding="utf-8")
        else:
            destination.write_bytes(archive_source.read_bytes())

    def fake_which(_name: str) -> None:
        """模拟系统环境中未预装目标命令。

        Args: _name。
        """
        return None  # noqa: RET501

    monkeypatch.delenv("GITLEAKS_BIN", raising=False)
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    monkeypatch.setattr(check_secrets.shutil, "which", fake_which)
    monkeypatch.setattr(check_secrets, "configured_version", lambda: "8.28.0")
    monkeypatch.setattr(check_secrets, "_asset_name", fake_asset)
    monkeypatch.setattr(check_secrets, "_download_file", fake_download)
    installed = check_secrets.resolve_binary()
    assert installed == (
        tmp_path / "cache" / "digitaltwin" / "gitleaks-8.28.0" / "gitleaks"
    )
    assert installed.read_bytes() == payload

    def bad_checksum(url: str, destination: Path) -> None:
        """写入不匹配的摘要文件以模拟校验失败。

        Args: url, destination。
        """
        if url.endswith("checksums.txt"):
            destination.write_text(f"{'0' * 64}  {asset}\n", encoding="utf-8")
        else:
            destination.write_bytes(archive_source.read_bytes())

    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "bad-cache"))
    monkeypatch.setattr(check_secrets, "_download_file", bad_checksum)
    with pytest.raises(GateError, match="SHA-256 校验失败"):
        check_secrets.resolve_binary()


def test_git_history_check_maps_exit_codes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证历史机密扫描按退出码区分通过、发现泄漏与异常。

    Args: tmp_path, monkeypatch。
    """
    binary = tmp_path / "gitleaks"
    monkeypatch.setattr(check_secrets, "resolve_binary", lambda: binary)
    with patch.object(
        subprocess,
        "run",
        return_value=subprocess.CompletedProcess([str(binary)], 0, "", ""),
    ):
        assert check_secrets.check_git_history_secrets() == []

    leak_output = (
        "RuleID: generic-api-key\nFile: a.yml\nLine: 10\nleaks found: 1"
    )
    with patch.object(
        subprocess,
        "run",
        return_value=subprocess.CompletedProcess(
            [str(binary)], 1, "", leak_output
        ),
    ):
        found = check_secrets.check_git_history_secrets()
    assert len(found) == 1
    assert "RuleID: generic-api-key" in found[0].detail
    assert "File: a.yml" in found[0].detail

    with (
        patch.object(
            subprocess,
            "run",
            return_value=subprocess.CompletedProcess(
                [str(binary)], 2, "", "config error"
            ),
        ),
        pytest.raises(GateError, match="异常退出"),
    ):
        check_secrets.check_git_history_secrets()


def test_working_tree_check_stages_relative_paths_and_uses_repo_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证工作树扫描暂存相对路径并使用仓库配置文件。

    Args: tmp_path, monkeypatch。
    """
    repo = tmp_path / "repo"
    (repo / "nested").mkdir(parents=True)
    (repo / "nested" / "sample.yml").write_text("key: ok\n", encoding="utf-8")
    config = repo / ".gitleaks.toml"
    config.write_text('title = "test"\n', encoding="utf-8")
    binary = tmp_path / "gitleaks"
    monkeypatch.setattr(check_secrets, "ROOT", repo)
    monkeypatch.setattr(check_secrets, "CONFIG", config)
    monkeypatch.setattr(check_secrets, "resolve_binary", lambda: binary)
    monkeypatch.setattr(
        check_secrets, "_working_tree_paths", lambda: ["nested/sample.yml"]
    )

    seen_files: list[bool] = []
    seen_commands: list[list[str]] = []

    def fake_run(command: list[str], cwd: Path) -> tuple[int, str]:
        """记录扫描命令与暂存状态并返回模拟发现结果。

        Args: command, cwd。
        """
        seen_commands.append(command)
        seen_files.append((cwd / "nested" / "sample.yml").is_file())
        return 1, "RuleID: generic-api-key\nFile: nested/sample.yml\nLine: 1"

    monkeypatch.setattr(check_secrets, "_run_gitleaks", fake_run)
    found = check_secrets.check_working_tree_secrets()
    assert seen_files == [True]
    assert "--no-git" in seen_commands[0]
    assert str(config) in seen_commands[0]
    assert len(found) == 1
    assert "nested/sample.yml" in found[0].detail

    monkeypatch.setattr(check_secrets, "_working_tree_paths", list)
    assert check_secrets.check_working_tree_secrets() == []
