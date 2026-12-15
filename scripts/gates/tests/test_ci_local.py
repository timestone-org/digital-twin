"""本地快闸的并发、工作目录及工具链错误传播。"""

import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]


def _run_fast(
    tmp_path: Path,
    uv_script: str,
    pnpm_script: str,
    expected_status: int,
    *options: str,
) -> str:
    """用临时工具替身执行实际的 Bash 入口。"""
    uv = tmp_path / "uv"
    uv.write_text(uv_script, encoding="utf-8")
    pnpm = tmp_path / "pnpm"
    pnpm.write_text(pnpm_script, encoding="utf-8")
    uv.chmod(0o700)
    pnpm.chmod(0o700)

    result = subprocess.run(
        [
            "bash",
            str(ROOT / "scripts/ci-local.sh"),
            "--fast",
            "--full",
            *options,
        ],
        env={
            "PATH": f"{tmp_path}{os.pathsep}{os.defpath}",
            "DIGITALTWIN_WEB_FIXTURE": str(ROOT / "web"),
            "TMPDIR": str(tmp_path),
        },
        capture_output=True,
        check=False,
        text=True,
        timeout=15,
    )
    assert result.returncode == expected_status, result.stdout + result.stderr
    return result.stdout + result.stderr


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


def test_fast_ci_overlaps_checks_and_reports_both_failures(
    tmp_path: Path,
) -> None:
    # 保持两端打开，让串行执行在 read 超时后能干净地报错。
    os.mkfifo(tmp_path / "ready")
    with (tmp_path / "ready").open("r+b", buffering=0):
        output = _run_fast(
            tmp_path,
            "#!/bin/sh\n"
            'echo ready > "$TMPDIR/ready"\n'
            'if [ "$5" = "scripts/gates/check_tests.py" ]; then\n'
            "    echo 'tests failed' >&2\n"
            "    exit 3\n"
            "fi\n",
            "#!/bin/bash\n"
            'if [ "$1" = lint:app-src ]; then\n'
            '    read -r -t 5 signal < "$TMPDIR/ready" || exit 4\n'
            "    echo 'lint failed'\n"
            "    exit 2\n"
            "fi\n",
            1,
            "--jobs",
            "2",
        )
    assert output.count("❌") == 2
    assert output.count("✅") == 31
    assert "tests failed" in output
    assert "lint failed" in output


def test_fast_ci_serial_limit_runs_each_check_once(tmp_path: Path) -> None:
    command = (
        "#!/bin/sh\n"
        'mkdir "$TMPDIR/busy" || exit 1\n'
        'echo "$*" >> "$TMPDIR/commands"\n'
        'rmdir "$TMPDIR/busy"\n'
    )
    output = _run_fast(tmp_path, command, command, 0, "-j", "1")
    commands = (tmp_path / "commands").read_text().splitlines()
    assert len(commands) == len(set(commands)) == 35
    assert output.count("✅") == 33
    assert any("check_generated_types.py" in item for item in commands)
    assert "lint:e2e" in commands
    manifest = json.loads((ROOT / "web/package.json").read_text())
    steps = manifest["scripts"]["lint"].split(" && ")
    assert sorted(
        f"pnpm {c}" for c in commands if c.startswith("lint:")
    ) == sorted(steps)


@pytest.mark.parametrize("options", [("--jobs",), ("-j", "0"), ("-j", "a")])
def test_fast_ci_rejects_invalid_limits(
    tmp_path: Path, options: tuple[str, ...]
) -> None:
    output = _run_fast(tmp_path, "#!/bin/sh\n", "#!/bin/sh\n", 2, *options)
    assert "--jobs" in output


@pytest.mark.parametrize(
    ("sample", "jobs", "workers"),
    [
        ("16 14 60", 8, 7),
        ("16 4 60", 3, 2),
        ("16 14 8", 2, 1),
        ("1 0 1", 1, 1),
        ("unavailable", 2, 1),
    ],
)
def test_fast_ci_budgets_lint_threads_with_other_checks(
    tmp_path: Path, sample: str, jobs: int, workers: int
) -> None:
    node = tmp_path / "node"
    node.write_text(f"#!/bin/sh\necho '{sample}'\n")
    node.chmod(0o700)
    output = _run_fast(
        tmp_path,
        "#!/bin/sh\nexit 0\n",
        "#!/bin/sh\n"
        'if [ "$1" = lint:app-src ]; then echo "$*" > "$TMPDIR/lint"; fi\n',
        0,
        "--jobs",
        "auto",
    )
    command = (tmp_path / "lint").read_text().strip()
    expected = f" --concurrency {workers}" if workers > 1 else ""
    assert command == f"lint:app-src{expected}"
    assert f"最多 {jobs} 项并行" in output
