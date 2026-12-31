#!/usr/bin/env python3
"""按构建与部署白名单打包项目源码并校验归档边界。"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import re
import shutil
import stat
import subprocess
import sys
import tarfile
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]  # 仓库根目录
ARCHIVE_PREFIX = "digital-twin"  # 发布归档基础名称前缀
# 允许的发布版本号格式
VERSION_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
DEFAULT_MTIME_S = 1_704_067_200  # 无法读取提交时间时的回退时间戳
MIN_ZIP_YEAR = 1980  # ZIP 规范支持的最小年份
GIT_TIMEOUT_S = 30  # 只读 git 查询超时秒数

# 根目录允许进入源码包的配置文件
ROOT_ALLOWLIST = frozenset({".env.example", ".env.template", ".gitignore"})
# 根 scripts 目录下允许打包的单个工具脚本
SCRIPT_FILE_ALLOWLIST = frozenset({"scripts/pack_effect_plugin.py"})
# 根 scripts 目录下允许打包的部署子目录前缀
SCRIPT_DIR_ALLOWLIST = ("scripts/sql/",)
# 后端根目录允许打包的 workspace 配置与构建文件
SERVER_ROOT_ALLOWLIST = frozenset(
    {
        "server/.dockerignore",
        "server/.python-version",
        "server/pyproject.toml",
        "server/uv.lock",
    }
)
# 后端允许打包的子目录前缀
SERVER_DIR_ALLOWLIST = (
    "server/deploy/",
    "server/lib/",
    "server/domain/",
    "server/services/",
)
# 前端根目录允许打包的 workspace 配置与构建文件
WEB_ROOT_ALLOWLIST = frozenset(
    {
        "web/.dockerignore",
        "web/Dockerfile",
        "web/package.json",
        "web/pnpm-lock.yaml",
        "web/pnpm-workspace.yaml",
        "web/tsconfig.base.json",
    }
)
WEB_DIR_ALLOWLIST = (  # 前端允许打包的子目录前缀
    "web/patches/",
    "web/app/",
    "web/packages/",
)
# AI 服务运行时读取的内置技能 Markdown 目录前缀
AI_RUNTIME_SKILL_PREFIXES = (
    "server/services/ai-server/src/ai_assistant/apps/chat/skills/library/",
    "server/services/ai-server/src/ai_assistant/apps/workflow/skills/",
    "server/services/ai-server/src/knowledge_server/apps/chat/skills/library/",
)
# 任何层级均禁止进入源码包的目录名
FORBIDDEN_DIR_SEGMENTS = frozenset(
    {
        ".agents",
        ".git",
        ".github",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        ".storybook",
        ".venv",
        ".vite",
        "__pycache__",
        "adr",
        "coverage",
        "dist",
        "docs",
        "node_modules",
        "stories",
        "storybook-static",
        "tests",
    }
)
# 任何层级均禁止进入源码包的顶层或说明文件名（小写）
FORBIDDEN_BASENAMES_LOWER = frozenset(
    {
        ".ds_store",
        "agents.md",
        "claude.md",
        "code_of_conduct.md",
        "context-map.md",
        "context.md",
        "contributing.md",
        "instruction.md",
        "readme.md",
        "security.md",
        "sources.md",
    }
)
# 禁止出现在源码包中的顶层路径前缀
FORBIDDEN_TOP_PREFIXES = (
    ".agents/",
    ".github/",
    "docs/",
    "examples/",
    "postman/",
    "scripts/ci/",
    "scripts/gates/",
    "web/e2e/",
)
# 生产构建与部署必需存在的关键文件清单
REQUIRED_RELEASE_PATHS = (
    ".env.example",
    ".env.template",
    "docker/compose.yml",
    "docker/compose.without_ai.yml",
    "docker/compose.storage.yml",
    "docker/mineru/Dockerfile",
    "docker/minio/Dockerfile",
    "docker/minio/init-bucket.sh",
    "docker/nginx/nginx.conf.template",
    "scripts/sql/hvac-source-views/create_views.sql",
    "server/.dockerignore",
    "server/pyproject.toml",
    "server/uv.lock",
    "server/deploy/Dockerfile",
    "server/deploy/migrate.py",
    "server/lib/pyproject.toml",
    "server/domain/collectwire/pyproject.toml",
    "server/domain/llmcore/pyproject.toml",
    "server/domain/timeseries/pyproject.toml",
    "server/services/ai-server/Dockerfile",
    "server/services/ai-server/pyproject.toml",
    "server/services/auth-server/Dockerfile",
    "server/services/auth-server/pyproject.toml",
    "server/services/collector-server/Dockerfile",
    "server/services/collector-server/pyproject.toml",
    "server/services/hierarchy-server/Dockerfile",
    "server/services/hierarchy-server/pyproject.toml",
    "server/services/opcua-server/Dockerfile",
    "server/services/opcua-server/pyproject.toml",
    "server/services/platform-server/Dockerfile",
    "server/services/platform-server/pyproject.toml",
    "server/services/platform-server/nodetools/package-lock.json",
    "server/services/platform-server/seed-assets/assets.zip",
    "server/services/platform-server/seed-assets/manifest.json",
    "server/services/realtime-hub/Dockerfile",
    "server/services/realtime-hub/pyproject.toml",
    "web/.dockerignore",
    "web/Dockerfile",
    "web/package.json",
    "web/pnpm-lock.yaml",
    "web/pnpm-workspace.yaml",
    "web/tsconfig.base.json",
    "web/app/index.html",
    "web/app/package.json",
    "web/app/vite.config.ts",
)


@dataclass(frozen=True)
class ReleaseArtifact:
    """单个发布归档文件的元数据。"""

    path: Path
    size_bytes: int
    sha256: str


@dataclass(frozen=True)
class PackageResult:
    """一次源码打包产出的文件统计与归档列表。"""

    version: str
    commit_sha: str
    root_name: str
    included_files: tuple[str, ...]
    excluded_count: int
    category_counts: dict[str, int]
    tarball: ReleaseArtifact
    zipball: ReleaseArtifact
    checksums: Path


def validate_version(version: str) -> str:
    """校验发布版本号不包含路径穿越或非法字符。

    Args: version。
    """
    cleaned = version.strip()
    if (
        not cleaned
        or ".." in cleaned
        or VERSION_PATTERN.fullmatch(cleaned) is None
    ):
        raise ValueError(f"非法的发布版本号：{version!r}")
    return cleaned


def is_secret_env_file(basename: str) -> bool:
    """判断文件名是否为不应分发的非模板环境密钥文件。

    Args: basename。
    """
    lowered = basename.lower()
    if not lowered.startswith(".env"):
        return False
    return not lowered.endswith((".example", ".template"))


def is_runtime_skill_markdown(relative_path: str) -> bool:
    """判断路径是否属于 AI 服务运行时必需的内置技能文档。

    Args: relative_path。
    """
    return relative_path.startswith(
        AI_RUNTIME_SKILL_PREFIXES
    ) and relative_path.lower().endswith(".md")


def _is_blocked_path(relative_path: str, parts: Sequence[str]) -> bool:
    """判断路径是否命中禁入目录、文档、代理或环境密钥规则。

    Args: relative_path, parts。
    """
    basename = parts[-1]
    lowered_name = basename.lower()
    if ".." in parts or "." in parts:
        return True
    if (
        is_secret_env_file(basename)
        or lowered_name in FORBIDDEN_BASENAMES_LOWER
    ):
        return True
    if any(segment.lower() in FORBIDDEN_DIR_SEGMENTS for segment in parts[:-1]):
        return True
    return lowered_name.endswith(".md") and not is_runtime_skill_markdown(
        relative_path
    )


def should_include(relative_path: str) -> bool:
    """按纯构建与部署白名单判断仓库相对路径是否进入源码包。

    Args: relative_path。
    """
    if not relative_path or relative_path.startswith("/"):
        return False
    parts = relative_path.split("/")
    if _is_blocked_path(relative_path, parts):
        return False
    return _matches_allowlist(relative_path, parts)


def _matches_allowlist(relative_path: str, parts: Sequence[str]) -> bool:
    """判断通过基础过滤的路径是否命中顶层区域白名单。

    Args: relative_path, parts。
    """
    if len(parts) == 1:
        return relative_path in ROOT_ALLOWLIST
    top_dir = parts[0]
    if top_dir == "docker":
        return True
    if top_dir == "scripts":
        return relative_path in SCRIPT_FILE_ALLOWLIST or (
            relative_path.startswith(SCRIPT_DIR_ALLOWLIST)
        )
    if top_dir == "server":
        return relative_path in SERVER_ROOT_ALLOWLIST or (
            relative_path.startswith(SERVER_DIR_ALLOWLIST)
        )
    if top_dir == "web":
        return relative_path in WEB_ROOT_ALLOWLIST or (
            relative_path.startswith(WEB_DIR_ALLOWLIST)
        )
    return False


def audit_selected_paths(
    selected: Sequence[str], *, require_full_repo: bool = True
) -> list[str]:
    """校验待打包清单不含禁入项且包含关键构建与运行文件。

    Args: selected, require_full_repo。
    """
    issues: list[str] = []
    for path in selected:
        issues.extend(_audit_single_path(path))
    if not require_full_repo:
        return issues
    selected_set = set(selected)
    issues.extend(
        f"缺少关键构建或部署文件：{required}"
        for required in REQUIRED_RELEASE_PATHS
        if required not in selected_set
    )
    for prefix in AI_RUNTIME_SKILL_PREFIXES:
        has_skill = any(
            path.startswith(prefix) and path.endswith("/SKILL.md")
            for path in selected
        )
        if not has_skill:
            issues.append(f"缺少 AI 运行时技能文件：{prefix}**/SKILL.md")
    return issues


def _audit_single_path(path: str) -> list[str]:
    """校验单条已选路径是否违反排除边界。

    Args: path。
    """
    issues: list[str] = []
    parts = path.split("/")
    basename = parts[-1]
    if path.startswith(FORBIDDEN_TOP_PREFIXES):
        issues.append(f"包含禁止的顶层目录文件：{path}")
    if any(segment.lower() in FORBIDDEN_DIR_SEGMENTS for segment in parts[:-1]):
        issues.append(f"包含禁止的子目录文件：{path}")
    if basename.lower() in FORBIDDEN_BASENAMES_LOWER:
        issues.append(f"包含禁止的文档或代理文件：{path}")
    if is_secret_env_file(basename):
        issues.append(f"包含非模板环境文件：{path}")
    if basename.lower().endswith(".md") and not is_runtime_skill_markdown(path):
        issues.append(f"包含非运行时 Markdown 文档：{path}")
    return issues


def _run_git(repo_root: Path, *args: str) -> bytes:
    """在指定仓库根目录执行只读 git 命令并返回原始字节输出。

    Args: repo_root, args。
    """
    git_executable = shutil.which("git")
    if git_executable is None:
        raise RuntimeError("未找到 git 可执行文件")
    completed = subprocess.run(  # noqa: S603 - 仅执行固定参数的只读 git 查询
        [git_executable, *args],
        cwd=repo_root,
        capture_output=True,
        check=False,
        timeout=GIT_TIMEOUT_S,
    )
    if completed.returncode != 0:
        detail = completed.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git {' '.join(args)} 执行失败：{detail}")
    return completed.stdout


def list_tracked_files(repo_root: Path) -> list[str]:
    """列出仓库中已跟踪的全部文件相对路径。

    Args: repo_root。
    """
    raw = _run_git(repo_root, "ls-files", "-z")
    return sorted(entry.decode("utf-8") for entry in raw.split(b"\0") if entry)


def read_commit_metadata(repo_root: Path) -> tuple[str, int]:
    """读取当前 HEAD 的完整提交哈希与提交时间戳。

    Args: repo_root。
    """
    sha = _run_git(repo_root, "rev-parse", "HEAD").decode("utf-8").strip()
    raw_time = (
        _run_git(repo_root, "show", "-s", "--format=%ct", "HEAD")
        .decode("utf-8")
        .strip()
    )
    mtime_s = int(raw_time) if raw_time.isdigit() else DEFAULT_MTIME_S
    return sha, mtime_s


def _validated_source_file(repo_root: Path, relative_path: str) -> Path:
    """校验待打包文件存在于仓库内且不是符号链接。

    Args: repo_root, relative_path。
    """
    root_resolved = repo_root.resolve(strict=True)
    candidate = repo_root / relative_path
    if candidate.is_symlink():
        raise ValueError(f"源码包不允许打包符号链接：{relative_path}")
    if not candidate.is_file():
        raise FileNotFoundError(f"待打包文件不存在：{relative_path}")
    resolved = candidate.resolve(strict=True)
    if not resolved.is_relative_to(root_resolved):
        raise ValueError(f"待打包文件路径越界：{relative_path}")
    return candidate


def _file_mode(path: Path) -> int:
    """提取归档条目应保留的标准化权限位。

    Args: path。
    """
    raw_mode = path.stat().st_mode
    return 0o755 if (raw_mode & stat.S_IXUSR) else 0o644


def _zip_datetime(mtime_s: int) -> tuple[int, int, int, int, int, int]:
    """将 Unix 时间戳转换为符合 ZIP 规范的 UTC 时间元组。

    Args: mtime_s。
    """
    moment = datetime.fromtimestamp(mtime_s, tz=UTC)
    if moment.year < MIN_ZIP_YEAR:
        return (MIN_ZIP_YEAR, 1, 1, 0, 0, 0)
    return (
        moment.year,
        moment.month,
        moment.day,
        moment.hour,
        moment.minute,
        moment.second,
    )


def _sha256_file(path: Path) -> str:
    """计算指定文件的 SHA-256 十六进制摘要。

    Args: path。
    """
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(65_536):
            digest.update(chunk)
    return digest.hexdigest()


def _write_tarball(
    repo_root: Path,
    selected: Sequence[str],
    output_path: Path,
    root_name: str,
    mtime_s: int,
) -> ReleaseArtifact:
    """将已选文件写入确定性的 .tar.gz 源码归档。

    Args: repo_root, selected, output_path, root_name, mtime_s。
    """
    with (
        output_path.open("wb") as raw,
        gzip.GzipFile(
            filename="", mode="wb", fileobj=raw, mtime=mtime_s
        ) as gz_stream,
        tarfile.open(
            fileobj=gz_stream, mode="w", format=tarfile.PAX_FORMAT
        ) as archive,
    ):
        for relative_path in selected:
            source = _validated_source_file(repo_root, relative_path)
            payload = source.read_bytes()
            info = tarfile.TarInfo(name=f"{root_name}/{relative_path}")
            info.size = len(payload)
            info.mtime = mtime_s
            info.mode = _file_mode(source)
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            archive.addfile(info, io.BytesIO(payload))
    return ReleaseArtifact(
        path=output_path,
        size_bytes=output_path.stat().st_size,
        sha256=_sha256_file(output_path),
    )


def _write_zipball(
    repo_root: Path,
    selected: Sequence[str],
    output_path: Path,
    root_name: str,
    mtime_s: int,
) -> ReleaseArtifact:
    """将已选文件写入确定性的 .zip 源码归档。

    Args: repo_root, selected, output_path, root_name, mtime_s。
    """
    stamp = _zip_datetime(mtime_s)
    with ZipFile(output_path, "w", compression=ZIP_DEFLATED) as archive:
        for relative_path in selected:
            source = _validated_source_file(repo_root, relative_path)
            info = ZipInfo(
                filename=f"{root_name}/{relative_path}", date_time=stamp
            )
            info.compress_type = ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | _file_mode(source)) << 16
            archive.writestr(info, source.read_bytes())
    return ReleaseArtifact(
        path=output_path,
        size_bytes=output_path.stat().st_size,
        sha256=_sha256_file(output_path),
    )


def categorize_paths(paths: Iterable[str]) -> dict[str, int]:
    """按顶层目录统计已打包文件的分类数量。

    Args: paths。
    """
    counts: Counter[str] = Counter()
    for path in paths:
        category = path.split("/", 1)[0] if "/" in path else "(root)"
        counts[category] += 1
    return dict(sorted(counts.items()))


def build_release_packages(
    repo_root: Path,
    output_dir: Path,
    version: str,
    *,
    require_full_repo: bool = True,
) -> PackageResult:
    """筛选重要源码文件、校验边界并生成归档与校验和文件。

    Args: repo_root, output_dir, version, require_full_repo。
    """
    clean_version = validate_version(version)
    tracked = list_tracked_files(repo_root)
    selected = tuple(path for path in tracked if should_include(path))
    if not selected:
        raise ValueError("筛选后的源码文件列表为空")
    issues = audit_selected_paths(selected, require_full_repo=require_full_repo)
    if issues:
        joined = "\n".join(f"- {issue}" for issue in issues)
        raise ValueError(f"源码包边界校验失败：\n{joined}")
    commit_sha, mtime_s = read_commit_metadata(repo_root)
    root_name = f"{ARCHIVE_PREFIX}-{clean_version}"
    output_dir.mkdir(parents=True, exist_ok=True)
    tarball = _write_tarball(
        repo_root,
        selected,
        output_dir / f"{root_name}-source.tar.gz",
        root_name,
        mtime_s,
    )
    zipball = _write_zipball(
        repo_root,
        selected,
        output_dir / f"{root_name}-source.zip",
        root_name,
        mtime_s,
    )
    checksums = output_dir / "SHA256SUMS.txt"
    checksum_lines = [
        f"{artifact.sha256}  {artifact.path.name}"
        for artifact in sorted(
            (tarball, zipball), key=lambda item: item.path.name
        )
    ]
    checksums.write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")
    return PackageResult(
        version=clean_version,
        commit_sha=commit_sha,
        root_name=root_name,
        included_files=selected,
        excluded_count=len(tracked) - len(selected),
        category_counts=categorize_paths(selected),
        tarball=tarball,
        zipball=zipball,
        checksums=checksums,
    )


def _format_size_mb(size_bytes: int) -> str:
    """将字节数格式化为可读的 MiB 文本。

    Args: size_bytes。
    """
    return f"{size_bytes / (1024 * 1024):.2f} MiB"


def render_summary_markdown(result: PackageResult) -> str:
    """生成用于 Release 说明与工作流摘要的 Markdown 文本。

    Args: result。
    """
    lines = [
        f"## DigitalTwin 源码发布包 `{result.version}`",
        "",
        f"- **提交**：`{result.commit_sha}`",
        f"- **打包文件数**：`{len(result.included_files)}` 个"
        f"（已排除 `{result.excluded_count}` 个文档、ADR、Agent、"
        "测试及 CI 文件）",
        "",
        "### 包含目录概览",
        "",
        "| 区域 | 文件数 |",
        "| --- | ---: |",
    ]
    lines.extend(
        f"| `{area}` | {count} |"
        for area, count in result.category_counts.items()
    )
    lines.extend(
        [
            "",
            "### 发布产物与校验和",
            "",
            "| 文件 | 大小 | SHA-256 |",
            "| --- | ---: | --- |",
            f"| `{result.tarball.path.name}` | "
            f"{_format_size_mb(result.tarball.size_bytes)} | "
            f"`{result.tarball.sha256}` |",
            f"| `{result.zipball.path.name}` | "
            f"{_format_size_mb(result.zipball.size_bytes)} | "
            f"`{result.zipball.sha256}` |",
            "",
            "> 归档仅包含生产构建与部署所需的源码、依赖锁文件、迁移、"
            "编排配置、环境模板与 AI 运行时内置技能资源；不包含 `docs/`、"
            "ADR、`AGENTS.md`、`.agents/`、`CONTEXT.md`、`tests/`、"
            "`examples/` 与 CI 配置。",
        ]
    )
    return "\n".join(lines) + "\n"


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """解析源码打包命令行参数。

    Args: argv。
    """
    parser = argparse.ArgumentParser(
        description="按纯构建与部署白名单打包 DigitalTwin 源码"
    )
    parser.add_argument(
        "--version", required=True, help="发布版本号（如 v1.0.0）"
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        required=True,
        help="输出归档与校验和的目标目录",
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=ROOT,
        help="Git 仓库根目录，默认当前仓库",
    )
    parser.add_argument(
        "--summary-markdown",
        type=Path,
        default=None,
        help="可选：将 Markdown 摘要写入指定路径",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    """执行源码打包并输出 JSON 摘要与可选 Markdown 报告。

    Args: argv。
    """
    args = _parse_args(argv)
    result = build_release_packages(
        args.repo_root, args.output_dir, args.version
    )
    if args.summary_markdown is not None:
        args.summary_markdown.parent.mkdir(parents=True, exist_ok=True)
        args.summary_markdown.write_text(
            render_summary_markdown(result), encoding="utf-8"
        )
    payload = {
        "version": result.version,
        "commit": result.commit_sha,
        "rootName": result.root_name,
        "includedCount": len(result.included_files),
        "excludedCount": result.excluded_count,
        "categories": result.category_counts,
        "tarball": result.tarball.path.name,
        "zipball": result.zipball.path.name,
        "checksums": result.checksums.name,
    }
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
