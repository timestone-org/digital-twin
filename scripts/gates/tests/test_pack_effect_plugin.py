"""特效插件打包脚本回归：确定性 ZIP 字节与拒绝符号链接越界。"""

from __future__ import annotations

import hashlib
import os
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

import pack_effect_plugin
import pytest


class PackEffectPluginTests(unittest.TestCase):
    """验证时间戳不影响打包摘要且拒绝文件与目录符号链接。"""

    def test_pack_directory_is_byte_deterministic_across_mtimes(self) -> None:
        """验证不同文件修改时间下生成的压缩包字节与摘要完全一致。"""
        with tempfile.TemporaryDirectory() as directory:
            plugin_dir = Path(directory) / "plugin"
            (plugin_dir / "assets").mkdir(parents=True)
            manifest = plugin_dir / "plugin.json"
            shader = plugin_dir / "assets" / "effect.glsl"
            manifest.write_text('{"slug":"demo"}\n', encoding="utf-8")
            shader.write_text("void main() {}\n", encoding="utf-8")
            (plugin_dir / ".DS_Store").write_bytes(b"junk")
            (plugin_dir / "__MACOSX").mkdir()
            (plugin_dir / "__MACOSX" / "x").write_bytes(b"junk")

            os.utime(manifest, (1_700_000_000, 1_700_000_000))
            os.utime(shader, (1_700_000_000, 1_700_000_000))
            first = pack_effect_plugin.pack_directory(plugin_dir)

            os.utime(manifest, (1_800_000_000, 1_800_000_000))
            os.utime(shader, (1_800_000_000, 1_800_000_000))
            second = pack_effect_plugin.pack_directory(plugin_dir)

            assert first == second
            assert (
                hashlib.sha256(first).hexdigest()
                == hashlib.sha256(second).hexdigest()
            )
            archive_path = Path(directory) / "check.zip"
            archive_path.write_bytes(first)
            with ZipFile(archive_path) as archive:
                assert archive.namelist() == [
                    "assets/effect.glsl",
                    "plugin.json",
                ]
                for info in archive.infolist():
                    assert info.date_time == (1980, 1, 1, 0, 0, 0)

    def test_pack_directory_rejects_file_and_dir_symlinks(self) -> None:
        """验证插件目录包含文件或目录符号链接时拒绝打包。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            secret = root / "secret.txt"
            secret.write_text("host-secret", encoding="utf-8")
            outside_dir = root / "outside"
            outside_dir.mkdir()
            (outside_dir / "leak.txt").write_text("leak", encoding="utf-8")

            plugin_file_link = root / "plugin_file_link"
            plugin_file_link.mkdir()
            (plugin_file_link / "plugin.json").write_text(
                "{}", encoding="utf-8"
            )
            (plugin_file_link / "leak.txt").symlink_to(secret)
            with pytest.raises(ValueError, match="符号链接"):
                pack_effect_plugin.pack_directory(plugin_file_link)

            plugin_dir_link = root / "plugin_dir_link"
            plugin_dir_link.mkdir()
            (plugin_dir_link / "plugin.json").write_text("{}", encoding="utf-8")
            (plugin_dir_link / "linked").symlink_to(
                outside_dir, target_is_directory=True
            )
            with pytest.raises(ValueError, match="符号链接"):
                pack_effect_plugin.pack_directory(plugin_dir_link)
