#!/usr/bin/env python3
"""机密扫描闸。

使用主干工作流指定的扫描器版本与规则配置，扫描提交历史与工作树改动。
"""

from __future__ import annotations

import hashlib
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

from _report import ROOT, GateError, Violation, main, read, run_git

WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"  # 主干工作流配置路径。
CONFIG = ROOT / ".gitleaks.toml"  # 机密扫描规则配置文件路径。
# 扫描器官方发布包下载地址前缀。
RELEASE_BASE = "https://github.com/gitleaks/gitleaks/releases/download"
DOWNLOAD_TIMEOUT_S = 60  # 下载扫描器超时秒数。
SCAN_TIMEOUT_S = 180  # 单次机密扫描超时秒数。
DETAIL_LIMIT = 400  # 违规诊断详情字符上限。
BINARY_MODE = 0o755  # 缓存可执行文件权限位。
CHECKSUM_COLUMNS = 2  # 校验和文件有效列数。

_STEP_HEAD = re.compile(r"^\s*- name:\s*gitleaks\s*$")  # 工作流扫描步骤起始行。
_NEXT_STEP = re.compile(r"^\s*- (?:name|uses):")  # 工作流下一步骤边界行。
# 工作流中扫描器版本号声明行。
_VERSION_LINE = re.compile(r"^\s*version=(?P<version>\d+\.\d+\.\d+)\s*$")

_PLATFORM_ASSETS = {  # 平台与架构对应的官方压缩包后缀映射。
    ("darwin", "arm64"): "darwin_arm64",
    ("darwin", "x86_64"): "darwin_x64",
    ("linux", "x86_64"): "linux_x64",
    ("linux", "amd64"): "linux_x64",
    ("linux", "aarch64"): "linux_arm64",
    ("linux", "arm64"): "linux_arm64",
}


def configured_version() -> str:
    """从主干工作流配置读取指定的扫描器版本号。"""
    lines = read(WORKFLOW).splitlines()
    for start, line in enumerate(lines):
        if not _STEP_HEAD.match(line):
            continue
        for body in lines[start + 1 :]:
            if _NEXT_STEP.match(body):
                break
            found = _VERSION_LINE.match(body)
            if found is not None:
                return found.group("version")
    raise GateError(f"{WORKFLOW.name} 中找不到 gitleaks 钉死版本号")


def _cache_binary(version: str) -> Path:
    """获取指定版本扫描器的本地缓存路径。

    Args: version。
    """
    cache_home = os.environ.get("XDG_CACHE_HOME")
    base = Path(cache_home) if cache_home else Path.home() / ".cache"
    return base / "digitaltwin" / f"gitleaks-{version}" / "gitleaks"


def _asset_name(version: str) -> str:
    """生成当前平台与架构对应的扫描器压缩包文件名。

    Args: version。
    """
    key = (sys.platform, platform.machine().lower())
    suffix = _PLATFORM_ASSETS.get(key)
    if suffix is None:
        raise GateError(
            f"不支持自动下载 gitleaks 的平台：{key[0]}/{key[1]}；"
            "请自行安装 gitleaks 或设置 GITLEAKS_BIN"
        )
    return f"gitleaks_{version}_{suffix}.tar.gz"


def _download_file(url: str, destination: Path) -> None:
    """下载远程文件到目标路径。

    Args: url, destination。
    """
    try:
        completed = subprocess.run(
            [
                "curl",
                "-sSfL",
                "--connect-timeout",
                "15",
                "--max-time",
                str(DOWNLOAD_TIMEOUT_S),
                "-o",
                str(destination),
                url,
            ],
            capture_output=True,
            text=True,
            timeout=DOWNLOAD_TIMEOUT_S + 5,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise GateError(
            f"无法下载 gitleaks（{error}）；"
            "请先安装 gitleaks 或设置 GITLEAKS_BIN"
        ) from error
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()[-200:]
        raise GateError(
            f"下载 gitleaks 失败：{detail}；请安装 gitleaks 或设置 GITLEAKS_BIN"
        )


def _expected_sha256(checksums_text: str, filename: str) -> str:
    """从校验和文本中提取目标文件的摘要值。

    Args: checksums_text, filename。
    """
    for line in checksums_text.splitlines():
        parts = line.split()
        if len(parts) == CHECKSUM_COLUMNS and (
            parts[1].lstrip("*") == filename
        ):
            return parts[0].lower()
    raise GateError(f"checksums.txt 中缺少 {filename} 的校验和")


def _extract_binary(archive: Path, destination: Path) -> None:
    """从压缩包提取扫描器可执行文件并写入目标路径。

    Args: archive, destination。
    """
    destination.parent.mkdir(parents=True, exist_ok=True)
    staged = destination.with_name(f".{destination.name}.{os.getpid()}.part")
    try:
        with tarfile.open(archive, "r:gz") as bundle:
            member = next(
                (
                    entry
                    for entry in bundle.getmembers()
                    if entry.isfile() and Path(entry.name).name == "gitleaks"
                ),
                None,
            )
            if member is None:
                raise GateError(
                    f"压缩包中未找到 gitleaks 可执行文件：{archive.name}"
                )
            extracted = bundle.extractfile(member)
            if extracted is None:
                raise GateError(f"无法读取压缩包内的 gitleaks：{archive.name}")
            with extracted, staged.open("wb") as output:
                shutil.copyfileobj(extracted, output)
        staged.chmod(BINARY_MODE)
        staged.replace(destination)
    except Exception:
        staged.unlink(missing_ok=True)
        raise


def _install_cached_binary(version: str, target: Path) -> Path:
    """下载并校验指定版本扫描器后写入缓存路径。

    Args: version, target。
    """
    asset = _asset_name(version)
    checksums_name = f"gitleaks_{version}_checksums.txt"
    with tempfile.TemporaryDirectory() as workspace:
        staging = Path(workspace)
        checksums_path = staging / checksums_name
        archive_path = staging / asset
        _download_file(
            f"{RELEASE_BASE}/v{version}/{checksums_name}", checksums_path
        )
        _download_file(f"{RELEASE_BASE}/v{version}/{asset}", archive_path)
        expected = _expected_sha256(read(checksums_path), asset)
        actual = hashlib.sha256(archive_path.read_bytes()).hexdigest().lower()
        if actual != expected:
            raise GateError(
                "gitleaks 压缩包 SHA-256 校验失败："
                f"期望 {expected}，实际 {actual}"
            )
        _extract_binary(archive_path, target)
    return target


def resolve_binary() -> Path:
    """解析可用的扫描器可执行文件路径。"""
    override = os.environ.get("GITLEAKS_BIN", "").strip()
    if override:
        candidate = Path(override)
        if not candidate.is_file() or not os.access(candidate, os.X_OK):
            raise GateError(f"GITLEAKS_BIN 不可执行：{override}")
        return candidate
    system_binary = shutil.which("gitleaks")
    if system_binary is not None:
        return Path(system_binary)
    version = configured_version()
    cached = _cache_binary(version)
    if cached.is_file() and os.access(cached, os.X_OK):
        return cached
    return _install_cached_binary(version, cached)


def _run_gitleaks(command: list[str], cwd: Path) -> tuple[int, str]:
    """在指定目录执行扫描命令并返回退出码与合并输出。

    Args: command, cwd。
    """
    try:
        completed = subprocess.run(
            command,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=SCAN_TIMEOUT_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise GateError(f"gitleaks 无法执行：{error}") from error
    combined = "\n".join(
        part.strip()
        for part in (completed.stdout, completed.stderr)
        if part.strip()
    )
    return completed.returncode, combined


def _format_detail(output: str) -> str:
    """提取脱敏后的关键机密扫描诊断信息。

    Args: output。
    """
    highlights = [
        line.strip()
        for line in output.splitlines()
        if line.strip().startswith(
            ("RuleID:", "File:", "Line:", "Fingerprint:")
        )
        or "leaks found:" in line
    ]
    lines = highlights or [
        line.strip() for line in output.splitlines() if line.strip()
    ]
    joined = " | ".join(lines[:6])
    return (
        joined[:DETAIL_LIMIT]
        if joined
        else "发现疑似机密，请本地执行 gitleaks 排查"
    )


def _working_tree_paths() -> list[str]:
    """收集工作区中未提交、已暂存与未跟踪的普通文件相对路径。"""
    raw = run_git("diff", "--name-only", "-z", "HEAD", "--")
    raw += run_git("diff", "--cached", "--name-only", "-z", "HEAD", "--")
    raw += run_git("ls-files", "--others", "--exclude-standard", "-z")
    return sorted(
        path
        for path in set(raw.split("\0")) - {""}
        if (ROOT / path).is_file() and not (ROOT / path).is_symlink()
    )


def check_git_history_secrets() -> list[Violation]:
    """扫描完整提交历史中的疑似机密。"""
    binary = resolve_binary()
    code, output = _run_gitleaks(
        [
            str(binary),
            "detect",
            "--source",
            ".",
            "-v",
            "--redact",
            "--no-banner",
            "--exit-code",
            "1",
        ],
        cwd=ROOT,
    )
    if code == 0:
        return []
    if code == 1:
        return [
            Violation(
                "Git 历史命中机密扫描",
                ".gitleaks.toml",
                _format_detail(output),
            )
        ]
    raise GateError(f"gitleaks 历史扫描异常退出（{code}）：{output[-300:]}")


def check_working_tree_secrets() -> list[Violation]:
    """扫描当前工作树中未提交改动里的疑似机密。"""
    dirty = _working_tree_paths()
    if not dirty:
        return []
    binary = resolve_binary()
    with tempfile.TemporaryDirectory() as workspace:
        staging = Path(workspace)
        for relative in dirty:
            destination = staging / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / relative, destination)
        code, output = _run_gitleaks(
            [
                str(binary),
                "detect",
                "--no-git",
                "--source",
                ".",
                "--config",
                str(CONFIG),
                "-v",
                "--redact",
                "--no-banner",
                "--exit-code",
                "1",
            ],
            cwd=staging,
        )
    if code == 0:
        return []
    if code == 1:
        return [
            Violation(
                "工作树改动命中机密扫描",
                ".gitleaks.toml",
                _format_detail(output),
            )
        ]
    raise GateError(f"gitleaks 工作树扫描异常退出（{code}）：{output[-300:]}")


CHECKS = (  # 本闸执行的全部检查项。
    check_git_history_secrets,
    check_working_tree_secrets,
)


if __name__ == "__main__":
    raise SystemExit(main("机密扫描检查", CHECKS))
