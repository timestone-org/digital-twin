"""主干 CI、本地快闸与各服务契约/迁移/类型检查的同步契约。"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any
from unittest.mock import patch

import check_generated_types
import check_openapi_sync
import check_typecheck_scope
import pytest
import yaml

from _report import GateError

ROOT = Path(__file__).resolve().parents[3]
CI_WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"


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
