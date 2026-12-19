#!/usr/bin/env python3
"""三维特效插件包（.dtefx.zip）离线校验与打包工具。

用法：
  uv run --directory server python ../scripts/pack_effect_plugin.py \\
    <源码目录> -o <输出.dtefx.zip>
"""

import argparse
import io
import json
import os
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from platform_server.apps.assets.errors import (
    EffectPluginArchiveInvalid,
    EffectPluginManifestInvalid,
    EffectPluginSecurityRejected,
)
from platform_server.apps.assets.services.plugin_security import (
    validate_plugin_archive,
)

# ZIP 确定性时间戳与标准普通文件权限位（0o100644）
_DETERMINISTIC_TIME = (1980, 1, 1, 0, 0, 0)
_FILE_EXTERNAL_ATTR = 0o100644 << 16


def _collect_plugin_files(source_dir: Path) -> list[tuple[str, Path]]:
    """收集源码目录下的常规文件，拒绝符号链接与目录逃逸。Args: source_dir。"""
    root = source_dir.resolve(strict=True)
    found: list[tuple[str, Path]] = []
    for dirpath, dirnames, filenames in os.walk(source_dir, followlinks=False):
        current = Path(dirpath)
        kept_dirs: list[str] = []
        for dirname in sorted(dirnames):
            if dirname.startswith(".") or dirname == "__MACOSX":
                continue
            candidate = current / dirname
            if candidate.is_symlink():
                raise ValueError(f"插件目录不允许符号链接：{candidate}")
            kept_dirs.append(dirname)
        dirnames[:] = kept_dirs
        for filename in sorted(filenames):
            if filename.startswith("."):
                continue
            file_path = current / filename
            if file_path.is_symlink():
                raise ValueError(f"插件目录不允许符号链接：{file_path}")
            resolved = file_path.resolve(strict=True)
            if not resolved.is_relative_to(root):
                raise ValueError(f"插件文件路径越界：{file_path}")
            rel = file_path.relative_to(source_dir).as_posix()
            found.append((rel, file_path))
    return sorted(found, key=lambda item: item[0])


def pack_directory(source_dir: Path) -> bytes:
    """将源码目录打成确定性 ZIP 字节。Args: source_dir。"""
    if not source_dir.is_dir():
        raise FileNotFoundError(f"插件目录不存在：{source_dir}")
    buf = io.BytesIO()
    with ZipFile(buf, "w", compression=ZIP_DEFLATED) as archive:
        for rel, file_path in _collect_plugin_files(source_dir):
            info = ZipInfo(filename=rel, date_time=_DETERMINISTIC_TIME)
            info.compress_type = ZIP_DEFLATED
            info.external_attr = _FILE_EXTERNAL_ATTR
            archive.writestr(info, file_path.read_bytes())
    return buf.getvalue()


def main() -> int:
    """CLI 入口：打包并用服务端同源安检闸门校验。"""
    parser = argparse.ArgumentParser(
        description="打包并校验 DigitalTwin 三维特效插件（.dtefx.zip）"
    )
    parser.add_argument(
        "source", type=Path, help="插件源码目录（含 plugin.json）"
    )
    parser.add_argument(
        "-o", "--output", type=Path, required=True, help="输出 .dtefx.zip 路径"
    )
    args = parser.parse_args()
    archive_bytes = pack_directory(args.source)
    try:
        validated = validate_plugin_archive(archive_bytes)
    except (
        EffectPluginArchiveInvalid,
        EffectPluginManifestInvalid,
        EffectPluginSecurityRejected,
    ) as error:
        sys.stderr.write(f"[校验失败] {error.message}\n")
        return 1
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(archive_bytes)
    summary = {
        "slug": validated.manifest.slug,
        "version": validated.manifest.version,
        "runtime": validated.manifest.runtime,
        "files": len(validated.files),
        "sizeBytes": validated.package_size_bytes,
        "sha256": validated.checksum,
        "warnings": list(validated.warnings),
        "output": str(args.output),
    }
    sys.stdout.write(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
