"""本地快闸的工作目录及工具链错误传播。"""

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def _run_fast(
    tmp_path: Path, uv_script: str, pnpm_script: str, expected_status: int
) -> str:
    """用临时工具替身执行实际的 Bash 入口。"""
    uv = tmp_path / "uv"
    uv.write_text(uv_script, encoding="utf-8")
    pnpm = tmp_path / "pnpm"
    pnpm.write_text(pnpm_script, encoding="utf-8")
    uv.chmod(0o700)
    pnpm.chmod(0o700)

    result = subprocess.run(
        ["bash", str(ROOT / "scripts/ci-local.sh"), "--fast"],
        env={
            "PATH": f"{tmp_path}{os.pathsep}{os.defpath}",
            "DIGITALTWIN_WEB_FIXTURE": str(ROOT / "web"),
        },
        capture_output=True,
        check=False,
        text=True,
        timeout=15,
    )
    assert result.returncode == expected_status, result.stdout
    return result.stdout


def test_fast_ci_fails_when_gate_scripts_have_type_errors(
    tmp_path: Path,
) -> None:
    output = _run_fast(
        tmp_path,
        "#!/bin/sh\n"
        'if [ "$*" = "run --project server pyright --project scripts" ]; then\n'
        "    echo 'gate scripts type error' >&2\n"
        "    exit 1\n"
        "fi\n",
        "#!/bin/sh\nexit 0\n",
        expected_status=1,
    )

    assert "gate scripts type error" in output


def test_fast_ci_runs_pnpm_from_web_workspace(tmp_path: Path) -> None:
    _run_fast(
        tmp_path,
        "#!/bin/sh\nexit 0\n",
        "#!/bin/sh\n"
        'if [ "$PWD" != "$DIGITALTWIN_WEB_FIXTURE" ]; then\n'
        "    echo 'pnpm outside web workspace' >&2\n"
        "    exit 1\n"
        "fi\n",
        expected_status=0,
    )
