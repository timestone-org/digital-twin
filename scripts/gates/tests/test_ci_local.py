"""本地快闸必须报告闸门脚本的类型检查失败。"""

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def test_fast_ci_fails_when_gate_scripts_have_type_errors(
    tmp_path: Path,
) -> None:
    """用替身隔离工具链，验证实际 Bash 入口的退出状态和诊断。"""
    uv = tmp_path / "uv"
    uv.write_text(
        "#!/bin/sh\n"
        'if [ "$*" = "run --project server pyright --project scripts" ]; then\n'
        "    echo 'gate scripts type error' >&2\n"
        "    exit 1\n"
        "fi\n",
        encoding="utf-8",
    )
    pnpm = tmp_path / "pnpm"
    pnpm.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    uv.chmod(0o700)
    pnpm.chmod(0o700)

    result = subprocess.run(
        ["bash", str(ROOT / "scripts/ci-local.sh"), "--fast"],
        env={"PATH": f"{tmp_path}{os.pathsep}{os.defpath}"},
        capture_output=True,
        check=False,
        text=True,
        timeout=15,
    )

    assert result.returncode != 0, result.stdout
    assert "gate scripts type error" in result.stdout
