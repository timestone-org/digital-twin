"""主干 CI、本地快闸与各服务契约/迁移/类型检查的同步契约。"""

from __future__ import annotations

import ast
import json
import subprocess
import sys
from pathlib import Path
from typing import Any
from unittest.mock import patch

import check_generated_types
import check_openapi_sync
import check_secrets
import check_service_deps
import check_typecheck_scope
import pytest
import yaml
from ci import run_structure_gates

from _report import GateError, Violation, parse

ROOT = Path(__file__).resolve().parents[3]
CI_WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"
NIGHTLY_WORKFLOW = ROOT / ".github" / "workflows" / "nightly.yml"


def _workflow_steps(job_name: str) -> list[dict[str, Any]]:
    data: dict[str, Any] = yaml.safe_load(
        CI_WORKFLOW.read_text(encoding="utf-8")
    )
    steps: list[dict[str, Any]] = data["jobs"][job_name]["steps"]
    return steps


def test_contracts_job_checks_openapi_for_every_exporter() -> None:
    exporters = sorted(
        path.parent.parent.relative_to(ROOT).as_posix()
        for path in (ROOT / "server" / "services").rglob(
            "scripts/export_openapi.py"
        )
    )
    checked = sorted(
        where.relative_to(ROOT).as_posix()
        for where, _ in check_openapi_sync.configured_steps()
    )
    assert checked == exporters


def test_contracts_job_checks_migration_reversibility_for_every_owner() -> None:
    owners = sorted(
        path.parent.relative_to(ROOT).as_posix()
        for path in (ROOT / "server" / "services").rglob("alembic.ini")
    )
    checked = sorted(
        str(step["working-directory"])
        for step in _workflow_steps("contracts")
        if "downgrade base" in str(step.get("run", ""))
    )
    assert checked == owners


def test_web_static_checks_point_search_and_generated_types() -> None:
    parsed = check_generated_types.configured_steps()
    joined = "\n".join(" ".join(command) for _, command in parsed)
    for script in (
        "export_types.py",
        "export_report_types.py",
        "export_hvac_compliance_types",
        "export_point_search_types",
    ):
        assert script in joined


def test_generated_types_gate_separates_drift_from_tool_failure() -> None:
    step = [(ROOT, ["uv", "run", "python", "export.py", "--check"])]
    drifted = subprocess.CompletedProcess(
        step[0][1], 1, "", "点位检索契约与 OpenAPI 不一致\n"
    )
    broken = subprocess.CompletedProcess(
        step[0][1], 1, "", "ModuleNotFoundError: pydantic\n"
    )
    with (
        patch.object(
            check_generated_types, "configured_steps", return_value=step
        ),
        patch.object(subprocess, "run", return_value=drifted),
    ):
        violations = check_generated_types.check_generated_types()
    assert len(violations) == 1
    assert "与 OpenAPI 不一致" in violations[0].detail
    with (
        patch.object(
            check_generated_types, "configured_steps", return_value=step
        ),
        patch.object(subprocess, "run", return_value=broken),
        pytest.raises(GateError, match="未跑起来"),
    ):
        check_generated_types.check_generated_types()


def test_typecheck_scope_includes_deploy_sources_and_excludes_tests() -> None:
    expected = {
        path.relative_to(ROOT).as_posix()
        for path in check_typecheck_scope.expected_sources()
    }
    assert "server/deploy/migrate.py" in expected
    assert not any(path.startswith("server/deploy/tests/") for path in expected)


def test_web_lint_and_typecheck_cover_e2e_sources() -> None:
    manifest: dict[str, Any] = json.loads(
        (ROOT / "web" / "package.json").read_text(encoding="utf-8")
    )
    scripts: dict[str, str] = manifest["scripts"]
    assert "e2e/tsconfig.json" in scripts["typecheck"]
    assert "pnpm lint:e2e" in scripts["lint"]
    assert "eslint e2e" in scripts["lint:e2e"]
    web_lint_sh = (ROOT / "scripts" / "ci" / "web_lint.sh").read_text(
        encoding="utf-8"
    )
    assert " e2e" in web_lint_sh


def test_web_static_avoids_duplicate_vue_tsc_and_redundant_setup_gates() -> (
    None
):
    steps = _workflow_steps("web-static")
    assert not any(
        step.get("uses") == "./.github/actions/setup-gates" for step in steps
    )
    build_step = next(step for step in steps if step.get("name") == "构建")
    assert str(build_step["run"]).strip() == "pnpm build:bundle"
    root_pkg: dict[str, Any] = json.loads(
        (ROOT / "web" / "package.json").read_text(encoding="utf-8")
    )
    app_pkg: dict[str, Any] = json.loads(
        (ROOT / "web" / "app" / "package.json").read_text(encoding="utf-8")
    )
    assert (
        root_pkg["scripts"]["build:bundle"]
        == "pnpm --filter @dt/app build:bundle"
    )
    assert app_pkg["scripts"]["build:bundle"] == "vite build"


def test_setup_gates_action_does_not_restore_uv_lock_cache() -> None:
    action_path = ROOT / ".github" / "actions" / "setup-gates" / "action.yml"
    data: dict[str, Any] = yaml.safe_load(
        action_path.read_text(encoding="utf-8")
    )
    uv_step = next(
        step
        for step in data["runs"]["steps"]
        if "setup-uv" in str(step.get("uses", ""))
    )
    inputs: dict[str, Any] = uv_step.get("with", {})
    assert inputs.get("enable-cache") is False
    assert "cache-dependency-glob" not in inputs


def test_server_coverage_saves_platform_and_opcua_timings_independently() -> (
    None
):
    save_steps = [
        step
        for step in _workflow_steps("server-coverage")
        if "actions/cache/save@" in str(step.get("uses", ""))
    ]
    by_path = {
        str(step["with"]["path"]): str(step["if"]) for step in save_steps
    }
    assert ".ci-test-timings/platform.json" in by_path
    assert ".ci-test-timings/opcua.json" in by_path
    assert "'platform'" in by_path[".ci-test-timings/platform.json"]
    assert "'opcua'" not in by_path[".ci-test-timings/platform.json"]
    assert "'opcua'" in by_path[".ci-test-timings/opcua.json"]
    assert "'platform'" not in by_path[".ci-test-timings/opcua.json"]


def test_structure_runner_propagates_failure_and_is_used_by_ci(
    tmp_path: Path,
) -> None:
    structure_steps = _workflow_steps("structure")
    assert any(
        "scripts/ci/run_structure_gates.py" in str(step.get("run", ""))
        for step in structure_steps
    )
    local_lines = (ROOT / "scripts" / "ci-local.sh").read_text(encoding="utf-8")
    non_structure = {
        "check_service_deps.py",
        "check_openapi_sync.py",
        "check_generated_types.py",
        "check_secrets.py",
        "check_ci_hygiene.py",
        "check_licenses.py",
        "check_logic_version.py",
    }
    local_gates = {
        f"{token}.py"
        for token in local_lines.split()
        if token.startswith("check_") and token.isidentifier()
    }
    assert set(run_structure_gates.STRUCTURE_GATES) == (
        local_gates - non_structure
    )
    ok_script = tmp_path / "ok.py"
    ok_script.write_text("print('ok')\n", encoding="utf-8")
    fail_script = tmp_path / "fail.py"
    fail_script.write_text("import sys; sys.exit(1)\n", encoding="utf-8")
    assert run_structure_gates.run_gates([ok_script], sys.executable) == 0
    assert (
        run_structure_gates.run_gates([ok_script, fail_script], sys.executable)
        == 1
    )


def test_report_parse_reflects_updated_content_at_same_path(
    tmp_path: Path,
) -> None:
    sample = tmp_path / "sample.py"
    sample.write_text("first_name = 1\n", encoding="utf-8")
    first_tree = parse(sample)
    assert first_tree is not None
    sample.write_text("second_name = 2\n", encoding="utf-8")
    second_tree = parse(sample)
    assert second_tree is not None
    names = {
        node.id for node in ast.walk(second_tree) if isinstance(node, ast.Name)
    }
    assert names == {"second_name"}


def test_web_lint_script_passes_concurrency_and_supports_single_worker(
    tmp_path: Path,
) -> None:
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    pnpm = fake_bin / "pnpm"
    pnpm.write_text(
        '#!/bin/sh\necho "$*" > "$TMPDIR/pnpm_args"\n', encoding="utf-8"
    )
    pnpm.chmod(0o700)
    base_env = {
        "PATH": f"{fake_bin}:/usr/bin:/bin",
        "TMPDIR": str(tmp_path),
        "CI_PAGES": "Home",
    }
    for concurrency, expected_flag in (("4", "--concurrency 4"), ("1", "")):
        result = subprocess.run(
            ["bash", str(ROOT / "scripts/ci/web_lint.sh"), "1"],
            cwd=ROOT,
            env={**base_env, "ESLINT_CONCURRENCY": concurrency},
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
        )
        assert result.returncode == 0, result.stderr
        recorded = (tmp_path / "pnpm_args").read_text(encoding="utf-8").strip()
        if expected_flag:
            assert expected_flag in recorded
        else:
            assert "--concurrency" not in recorded


def test_service_deps_parallel_check_preserves_order_and_errors(
    tmp_path: Path,
) -> None:
    services = [tmp_path / "a-service", tmp_path / "b-service"]

    def fake_check(service: Path) -> list[Violation]:
        return [Violation("rule", service.name, "missing")]

    with (
        patch.object(check_service_deps, "service_dirs", return_value=services),
        patch.object(check_service_deps, "selected_service", return_value=True),
        patch.object(
            check_service_deps, "_check_service", side_effect=fake_check
        ),
    ):
        found = check_service_deps.check_services_declare_what_they_import()
    assert [item.where for item in found] == ["a-service", "b-service"]


def test_nightly_workflow_shards_opcua_mutation_and_reports_all_jobs() -> None:
    data: dict[str, Any] = yaml.safe_load(
        NIGHTLY_WORKFLOW.read_text(encoding="utf-8")
    )
    jobs: dict[str, Any] = data["jobs"]
    assert jobs["mutation-opcua"]["strategy"]["matrix"]["shard"] == [1, 2, 3]
    a11y_steps: list[dict[str, Any]] = jobs["a11y"]["steps"]
    assert any(
        "actions/cache@" in str(step.get("uses", "")) for step in a11y_steps
    )
    build_step = next(step for step in a11y_steps if step.get("name") == "构建")
    assert str(build_step["run"]).strip() == "pnpm build:bundle"
    assert set(jobs["report"]["needs"]) == set(jobs) - {"report"}


def test_secrets_gate_and_local_act_stay_aligned_with_ci() -> None:
    version = check_secrets.configured_version()
    secrets_steps = _workflow_steps("secrets")
    assert any(
        f"version={version}" in str(step.get("run", ""))
        for step in secrets_steps
    )
    local_script = (ROOT / "scripts" / "ci-local.sh").read_text(
        encoding="utf-8"
    )
    assert (
        "for job in secrets hygiene structure server-static web-static web-lint"
        in local_script
    )
    actrc = (ROOT / ".actrc").read_text(encoding="utf-8")
    assert "--pull=false" in actrc


def test_web_focused_runs_global_contracts_for_page_only_changes(
    tmp_path: Path,
) -> None:
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    pnpm = fake_bin / "pnpm"
    pnpm.write_text(
        '#!/bin/sh\necho "$*" > "$TMPDIR/vitest_args"\n', encoding="utf-8"
    )
    pnpm.chmod(0o700)
    result = subprocess.run(
        ["bash", str(ROOT / "scripts/ci/web_focused.sh")],
        cwd=ROOT,
        env={
            "PATH": f"{fake_bin}:/usr/bin:/bin",
            "TMPDIR": str(tmp_path),
            "CI_PAGES": "Assets",
            "CI_WIRE": "false",
        },
        capture_output=True,
        text=True,
        check=False,
        timeout=10,
    )
    assert result.returncode == 0, result.stderr
    recorded = (tmp_path / "vitest_args").read_text(encoding="utf-8")
    assert "app/tests/pages/Assets/" in recorded
    assert "app/tests/contract/" in recorded
    assert ".contract.spec.ts" in recorded


def test_web_lint_includes_e2e_when_pages_are_scoped(tmp_path: Path) -> None:
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    pnpm = fake_bin / "pnpm"
    pnpm.write_text(
        '#!/bin/sh\necho "$*" > "$TMPDIR/pnpm_args"\n', encoding="utf-8"
    )
    pnpm.chmod(0o700)
    result = subprocess.run(
        ["bash", str(ROOT / "scripts/ci/web_lint.sh"), "2"],
        cwd=ROOT,
        env={
            "PATH": f"{fake_bin}:/usr/bin:/bin",
            "TMPDIR": str(tmp_path),
            "CI_PAGES": "Home",
            "ESLINT_CONCURRENCY": "1",
        },
        capture_output=True,
        text=True,
        check=False,
        timeout=10,
    )
    assert result.returncode == 0, result.stderr
    recorded = (tmp_path / "pnpm_args").read_text(encoding="utf-8")
    assert " e2e" in f" {recorded}"


def test_supply_chain_job_audits_platform_nodetools() -> None:
    steps = _workflow_steps("supply-chain")
    assert any(
        step.get("working-directory")
        == "server/services/platform-server/nodetools"
        and "npm audit --omit=dev --audit-level=high"
        in str(step.get("run", ""))
        for step in steps
    )


def test_web_lint_caps_default_concurrency_and_worker_heap_for_ci(
    tmp_path: Path,
) -> None:
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    nproc = fake_bin / "nproc"
    nproc.write_text("#!/bin/sh\necho 4\n", encoding="utf-8")
    nproc.chmod(0o700)
    pnpm = fake_bin / "pnpm"
    pnpm.write_text(
        '#!/bin/sh\necho "$*" > "$TMPDIR/pnpm_args"\n', encoding="utf-8"
    )
    pnpm.chmod(0o700)
    result = subprocess.run(
        ["bash", str(ROOT / "scripts/ci/web_lint.sh"), "1"],
        cwd=ROOT,
        env={
            "PATH": f"{fake_bin}:/usr/bin:/bin",
            "TMPDIR": str(tmp_path),
            "CI_PAGES": "Home",
        },
        capture_output=True,
        text=True,
        check=False,
        timeout=10,
    )
    assert result.returncode == 0, result.stderr
    recorded = (tmp_path / "pnpm_args").read_text(encoding="utf-8").strip()
    assert "--concurrency 2" in recorded

    eslint_step = next(
        step
        for step in _workflow_steps("web-lint")
        if step.get("name") == "ESLint"
    )
    env: dict[str, Any] = eslint_step["env"]
    assert "--max-old-space-size=6144" in str(env.get("NODE_OPTIONS", ""))
    assert str(env.get("ESLINT_CONCURRENCY", "")) == "2"
