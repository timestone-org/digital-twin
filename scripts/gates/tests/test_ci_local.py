"""本地快闸的并发、工作目录及工具链错误传播。"""

import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]  # 仓库根目录


def _run_fast(
    tmp_path: Path,
    uv_script: str,
    pnpm_script: str,
    expected_status: int,
    *options: str,
    npm_script: str = "#!/bin/sh\nexit 0\n",
) -> str:
    """用临时工具替身执行本地快闸入口并校验退出码。

    Args: tmp_path, uv_script, pnpm_script, expected_status, options,
        npm_script。
    """
    uv = tmp_path / "uv"
    uv.write_text(uv_script, encoding="utf-8")
    pnpm = tmp_path / "pnpm"
    pnpm.write_text(pnpm_script, encoding="utf-8")
    npm = tmp_path / "npm"
    npm.write_text(npm_script, encoding="utf-8")
    uv.chmod(0o700)
    pnpm.chmod(0o700)
    npm.chmod(0o700)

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
    """验证门禁脚本类型检查失败时本地快闸会退出并上报错误。

    Args: tmp_path。
    """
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
    """验证本地快闸在前端工作区目录下执行 pnpm。

    Args: tmp_path。
    """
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
    """验证本地快闸并发执行检查并完整汇总多处失败。

    Args: tmp_path。
    """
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
    assert output.count("✅") == 37
    assert "tests failed" in output
    assert "lint failed" in output


def test_fast_ci_serial_limit_runs_each_check_once(tmp_path: Path) -> None:
    """验证串行模式下每项快闸检查仅执行一次且无遗漏。

    Args: tmp_path。
    """
    command = (
        "#!/bin/sh\n"
        'mkdir "$TMPDIR/busy" || exit 1\n'
        'echo "$*" >> "$TMPDIR/commands"\n'
        'rmdir "$TMPDIR/busy"\n'
    )
    output = _run_fast(
        tmp_path, command, command, 0, "-j", "1", npm_script=command
    )
    commands = (tmp_path / "commands").read_text().splitlines()
    assert len(commands) == len(set(commands)) == 44
    assert output.count("✅") == 39
    assert any("check_secrets.py" in item for item in commands)
    assert any("check_generated_types.py" in item for item in commands)
    assert any("check_bundle_budget.py" in item for item in commands)
    assert "build:bundle" in commands
    assert any(
        item.startswith("exec vitest run ") and ".contract.spec.ts" in item
        for item in commands
    )
    assert any("pip-audit" in item for item in commands)
    assert "audit --audit-level=high" in commands
    assert "audit --omit=dev --audit-level=high" in commands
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
    """验证本地快闸拒绝非法的并发参数。

    Args: tmp_path, options。
    """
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
    """验证自动并发模式按资源容量分配并行数与 lint 线程数。

    Args: tmp_path, sample, jobs, workers。
    """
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


def _run_scoped_fast(
    tmp_path: Path,
    scope_lines: str,
) -> list[str]:
    """用固定选测计划运行快闸并返回实际启动的检查项名称。

    Args: tmp_path, scope_lines。
    """
    uv = tmp_path / "uv"
    uv.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    pnpm = tmp_path / "pnpm"
    pnpm.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    python_bin = tmp_path / "python3"
    python_bin.write_text(
        "#!/bin/sh\n"
        'if [ "$2" = "baseline" ]; then\n'
        "    echo '0123456789abcdef0123456789abcdef01234567'\n"
        "    exit 0\n"
        "fi\n"
        "cat <<'EOF'\n"
        f"{scope_lines}\n"
        "EOF\n",
        encoding="utf-8",
    )
    for tool in (uv, pnpm, python_bin):
        tool.chmod(0o700)
    result = subprocess.run(
        ["bash", str(ROOT / "scripts/ci-local.sh"), "--fast", "-j", "1"],
        env={
            "PATH": f"{tmp_path}{os.pathsep}{os.defpath}",
            "TMPDIR": str(tmp_path),
        },
        capture_output=True,
        check=False,
        text=True,
        timeout=15,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    return [
        line.removeprefix("启动 ").strip()
        for line in result.stdout.splitlines()
        if line.startswith("启动 ")
    ]


def test_fast_ci_selects_high_risk_web_and_stage1_checks_for_page_change(
    tmp_path: Path,
) -> None:
    """验证页面改动会选中高风险前端与第一阶段门禁检查。

    Args: tmp_path。
    """
    started = set(
        _run_scoped_fast(
            tmp_path,
            'jobs=["web-focused","web-lint","web-static"]\n'
            "suites=\n"
            "pages=Assets\n"
            "wire=false",
        )
    )
    assert {
        "check_secrets",
        "check_ci_hygiene",
        "check_config_secrets",
        "check_api_contract",
        "web-contracts",
        "web-build",
        "lint:app-src",
        "lint:app-tests",
        "lint:e2e",
        "typecheck",
        "prettier",
    } <= started
    assert not (
        started
        & {"pyright", "pip-audit", "pnpm-audit", "lint:config", "lint:packages"}
    )


def test_fast_ci_runs_web_contracts_on_backend_contract_change(
    tmp_path: Path,
) -> None:
    """验证后端契约改动会触发前端契约检查。

    Args: tmp_path。
    """
    started = set(
        _run_scoped_fast(
            tmp_path,
            'jobs=["contracts","server-coverage","server-static","server-test"]\n'
            "suites=opcua\n"
            "pages=\n"
            "wire=false",
        )
    )
    assert {"check_secrets", "check_openapi_sync", "web-contracts"} <= started
    assert "web-build" not in started
    assert "pip-audit" not in started


def test_local_test_mode_exports_baseline_and_runs_coverage_and_contracts(
    tmp_path: Path,
) -> None:
    """验证本地测试模式导出基线并执行覆盖率与契约检查。Args: tmp_path。"""
    head_sha = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
    ).strip()
    log = tmp_path / "invocations.log"
    uv = tmp_path / "uv"
    uv.write_text(
        '#!/bin/sh\necho "uv|${BASELINE:-}|$*" >> "$LOG_FILE"\n',
        encoding="utf-8",
    )
    pnpm = tmp_path / "pnpm"
    pnpm.write_text(
        '#!/bin/sh\necho "pnpm|${BASELINE:-}|$*" >> "$LOG_FILE"\n',
        encoding="utf-8",
    )
    act = tmp_path / "act"
    act.write_text(
        '#!/bin/sh\necho "act|${BASELINE:-}|$*" >> "$LOG_FILE"\n',
        encoding="utf-8",
    )
    python_bin = tmp_path / "python3"
    python_bin.write_text(
        "#!/bin/sh\n"
        'if [ "$2" = "baseline" ]; then\n'
        f"    echo '{head_sha}'\n"
        "    exit 0\n"
        "fi\n"
        'if [ "$2" = "event" ]; then\n'
        "    echo '{}'\n"
        "    exit 0\n"
        "fi\n"
        "cat <<'EOF'\n"
        'jobs=["contracts","server-coverage","server-static","server-test","web-coverage","web-lint","web-static","web-test"]\n'
        "suites=platform\n"
        "pages=\n"
        "wire=true\n"
        "EOF\n",
        encoding="utf-8",
    )
    for tool in (uv, pnpm, act, python_bin):
        tool.chmod(0o700)
    result = subprocess.run(
        ["bash", str(ROOT / "scripts/ci-local.sh"), "--test"],
        env={
            "PATH": f"{tmp_path}{os.pathsep}{os.defpath}",
            "TMPDIR": str(tmp_path),
            "LOG_FILE": str(log),
        },
        capture_output=True,
        check=False,
        text=True,
        timeout=15,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    recorded = log.read_text(encoding="utf-8").splitlines()
    assert any(
        line.startswith(f"pnpm|{head_sha}|") and "--coverage" in line
        for line in recorded
    )
    assert any("check_coverage.py web" in line for line in recorded)
    assert any(
        f"diff-cover web/coverage/lcov.info --compare-branch {head_sha}" in line
        for line in recorded
    )
    assert any(
        line.startswith("act|")
        and "--env CI_LOCAL_TEST=1 -j server-coverage" in line
        for line in recorded
    )
    assert any(
        line.startswith("act|") and "-j contracts" in line for line in recorded
    )


def test_ci_local_exit_traps_never_reference_function_local_variables() -> None:
    """验证本地 CI 脚本的退出清理钩子不引用函数局部变量。"""
    lines = (
        (ROOT / "scripts/ci-local.sh").read_text(encoding="utf-8").splitlines()
    )
    is_in_function = False
    locals_in_scope: set[str] = set()
    for line in lines:
        stripped = line.strip()
        if stripped.endswith("() {"):
            is_in_function = True
            locals_in_scope = set()
            continue
        if is_in_function and stripped == "}":
            is_in_function = False
            locals_in_scope = set()
            continue
        if not is_in_function:
            continue
        if stripped.startswith("local "):
            tokens = [
                part.split("=", 1)[0]
                for part in stripped.removeprefix("local ").split()
                if not part.startswith("-")
            ]
            locals_in_scope.update(tokens)
        if stripped.startswith("trap ") and "EXIT" in stripped:
            for name in locals_in_scope:
                assert (
                    f"${name}" not in stripped
                ), f"EXIT trap 不得引用函数 local 变量 {name}：{stripped}"
                assert (
                    f"${{{name}" not in stripped
                ), f"EXIT trap 不得引用函数 local 变量 {name}：{stripped}"
