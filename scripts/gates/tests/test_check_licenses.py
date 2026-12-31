"""许可证闸对 platform-server/nodetools 锁文件的解析、GPL 阻断与评审检查。"""

import json
from pathlib import Path

import check_licenses
import pytest

import _report


def test_nodetools_lockfile_blocks_gpl_and_requires_review_for_lgpl(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证 nodetools 锁文件阻断 GPL 依赖并要求评审 LGPL 依赖。

    Args: tmp_path, monkeypatch。
    """
    lock = tmp_path / "package-lock.json"
    lock.write_text(
        json.dumps(
            {
                "name": "platform-nodetools",
                "lockfileVersion": 3,
                "packages": {
                    "": {"name": "platform-nodetools"},
                    "node_modules/safe-pkg": {
                        "version": "1.0.0",
                        "license": "MIT",
                    },
                    "node_modules/@img/sharp-libvips-linux-x64": {
                        "version": "1.3.5",
                        "license": "LGPL-3.0-or-later",
                    },
                    "node_modules/copyleft-pkg": {
                        "version": "1.0.0",
                        "license": "GPL-3.0-only",
                    },
                    "node_modules/dev-only-gpl": {
                        "version": "1.0.0",
                        "license": "GPL-3.0-only",
                        "dev": True,
                    },
                },
            }
        ),
        encoding="utf-8",
    )
    reviewed = tmp_path / "licenses-reviewed.json"
    reviewed.write_text("{}", encoding="utf-8")

    def _empty_python() -> dict[str, str]:
        """返回空的 Python 许可证映射。"""
        return {}

    monkeypatch.setattr(_report, "ROOT", tmp_path)
    monkeypatch.setattr(check_licenses, "ROOT", tmp_path)
    monkeypatch.setattr(check_licenses, "PNPM_STORE", tmp_path / "missing-pnpm")
    monkeypatch.setattr(check_licenses, "NODETOOLS_LOCK", lock)
    monkeypatch.setattr(check_licenses, "REVIEWED", reviewed)
    monkeypatch.setattr(check_licenses, "_python_licenses", _empty_python)

    copyleft = check_licenses.check_no_copyleft()
    assert [item.detail for item in copyleft] == [
        "npm:copyleft-pkg → GPL-3.0-only"
    ]

    unreviewed = check_licenses.check_other_licenses_are_reviewed()
    assert [item.detail for item in unreviewed] == [
        "npm:@img/sharp-libvips-linux-x64 → LGPL-3.0-or-later"
    ]

    reviewed.write_text(
        json.dumps({"npm:@img/sharp-*": "LGPL dynamic link reviewed"}),
        encoding="utf-8",
    )
    assert check_licenses.check_other_licenses_are_reviewed() == []
