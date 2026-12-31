"""本地与主干按改动选测，未知影响范围时必须全量验证。"""

import json
import tomllib
from pathlib import Path

import ci_scope
import pytest
import yaml
from ci.sharding import backend_plan, write_plan
from ci.verify_reports import verify_backend
from ci_scope import (
    ALL,
    DOMAINS,
    SERVICES,
    changes,
    plan,
    verify_jobs,
)

ROOT = Path(__file__).resolve().parents[3]  # 仓库根目录


def test_unavailable_baselines_are_not_an_empty_diff() -> None:
    """验证不可用的基线引用不会返回空变更集合。"""
    assert changes("0" * 40, is_local=False) is None
    assert changes("invalid", is_local=False) is None


def test_domain_consumers_match_workspace() -> None:
    """验证领域包改动映射的消费服务集合与工作区依赖一致。"""
    for package in DOMAINS:
        consumers: set[str] = set()
        for service, name in SERVICES.items():
            project = ROOT / "server/services" / service / "pyproject.toml"
            if (
                package
                in tomllib.loads(project.read_text())["project"]["dependencies"]
            ):
                consumers.add(name)
                if service == "ai-server":
                    consumers.add("knowledge")
        result = plan([f"server/domain/{package}/src/code.py"])
        assert result.suites == consumers | {package}


def test_page_selection_and_consumer_pages() -> None:
    """验证页面改动会连带选中消费页面及对应前端作业。"""
    scope = plan(["web/app/src/pages/Modeling/scripts/graph.ts"])
    assert scope.pages == {"Modeling", "Hvac"}
    assert not scope.suites
    assert scope.jobs() == {"web-static", "web-lint", "web-focused"}
    assert "web-test" in plan(["web/app/src/router/index.ts"]).jobs()


def test_service_test_does_not_trigger_other_services() -> None:
    """验证单服务测试文件改动不会触发其他服务的测试套件。"""
    scope = plan(["server/services/auth-server/tests/unit/test_login.py"])
    assert scope.suites == {"auth"}
    assert scope.jobs() == {"server-static", "server-test", "server-coverage"}


@pytest.mark.parametrize(
    "path",
    [
        "scripts/ci-local.sh",
        ".github/workflows/ci.yml",
        "unknown",
        "server/services/new/src/app.py",
    ],
)
def test_uncertain_changes_run_every_job(path: str) -> None:
    """验证无法确定影响范围的改动会触发全量检查。

    Args: path。
    """
    assert plan([path]).suites == ALL
    assert "web-test" in plan([path]).jobs()


def test_gate_rejects_unexpected_skips() -> None:
    """验证汇总门禁拒绝计划外跳过或失败的作业。"""
    scope = plan(["README.md"])
    assert not scope.jobs()
    jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())[
        "jobs"
    ]
    results = dict.fromkeys(jobs["gate"]["needs"], "skipped")
    for job in ("secrets", "structure", "hygiene"):
        results[job] = "success"
    verify_jobs(scope.jobs(), results)
    with pytest.raises(ValueError, match="结果与计划"):
        verify_jobs(plan(["web/app/src/pages/Hvac/index.vue"]).jobs(), results)
    results["web-test"] = "failure"
    with pytest.raises(ValueError, match="结果与计划"):
        verify_jobs(scope.jobs(), results)


def test_matrix_for_only_one_service() -> None:
    """验证仅选中单一服务时矩阵计划只包含该服务分片。"""
    scope = plan(["server/services/opcua-server/src/app.py"])
    selected = scope.suites
    assert [s.suite for s in backend_plan("18", selected, scope.jobs())] == [
        "opcua"
    ] * 4
    assert json.dumps(sorted(selected)) == '["opcua"]'


def test_platform_internal_change_only_runs_platform(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证平台内部改动仅选中平台套件及相关作业。

    Args: monkeypatch。
    """
    scope = plan(
        [
            "server/services/platform-server/src/platform_server/apps/hvac/services/load.py"
        ]
    )
    assert scope.jobs() == {
        "server-static",
        "server-test",
        "server-coverage",
        "contracts",
    }
    assert scope.suites == {"platform"}
    shards = backend_plan("18", scope.suites, scope.jobs())
    assert [item.suite for item in shards] == ["platform"] * 10
    monkeypatch.setenv("CI_SUITES", scope.outputs()["suites"])
    assert [key for key in SERVICES if ci_scope.selected_service(key)] == [
        "platform-server"
    ]


def test_platform_consumers_and_combined_changes() -> None:
    """验证平台契约、迁移与基础设施改动会扩展到对应消费方。"""
    root = "server/services/platform-server/"
    assert (
        "web-focused"
        in plan([root + "src/platform_server/apps/modeling/registry.py"]).jobs()
    )
    scope = plan([root + "openapi.json", "web/app/src/pages/Home/index.vue"])
    assert scope.suites == {"platform", "assistant", "auth"}
    assert scope.pages == {"Home"}
    assert scope.should_test_wire
    assert "web-focused" in scope.jobs()
    assert "web-test" not in scope.jobs()
    assert plan(
        ["server/services/collector-server/migrations/versions/t.py"]
    ).suites == {"collector", "platform"}
    assert plan(["server/lib/src/lib/auth.py"]).suites == ALL


def test_local_diff_preserves_both_rename_paths_and_untracked_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证本地差异收集保留重命名前后路径与未跟踪文件。

    Args: tmp_path, monkeypatch。
    """
    monkeypatch.setattr(ci_scope, "ROOT", tmp_path)
    git = ci_scope.git
    git("init", "-q")
    git("config", "user.name", "CI")
    git("config", "user.email", "ci@example.invalid")
    (tmp_path / "old").write_text("first")
    (tmp_path / "edit").write_text("before")
    git("add", ".")
    git("commit", "-qm", "base")
    base = git("rev-parse", "HEAD").strip()
    git("mv", "old", "new")
    git("commit", "-qm", "move")
    (tmp_path / "edit").write_text("after")
    (tmp_path / "pending").write_text("staged")
    git("add", "pending")
    (tmp_path / "pending").unlink()
    (tmp_path / "new file").write_text("added")
    assert changes(base, is_local=False) == {"old", "new"}
    assert changes(base, is_local=True) == {
        "old",
        "new",
        "edit",
        "pending",
        "new file",
    }


def test_local_and_push_select_same_jobs_for_committed_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证已提交改动在本地与推送模式下选出一致的作业计划。

    Args: tmp_path, monkeypatch。
    """
    monkeypatch.setattr(ci_scope, "ROOT", tmp_path)
    git = ci_scope.git
    git("init", "-q")
    git("config", "user.name", "CI")
    git("config", "user.email", "ci@example.invalid")
    git("commit", "-qm", "base", "--allow-empty")
    base = git("rev-parse", "HEAD").strip()
    git("update-ref", "refs/remotes/origin/main", base)
    target = tmp_path / "server/services/platform-server/src/app.py"
    target.parent.mkdir(parents=True)
    target.write_text("pass")
    git("add", ".")
    git("commit", "-qm", "platform")
    monkeypatch.delenv("ACT", raising=False)
    monkeypatch.setenv("GITHUB_EVENT_NAME", "push")
    monkeypatch.setenv("BASELINE", base)
    output = tmp_path / ".git/plan"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    ci_scope.workflow()
    expected = plan(changes(ci_scope.baseline(), is_local=True)).outputs()
    assert output.read_text().splitlines() == [
        f"{key}={value}" for key, value in expected.items()
    ]
    assert expected["suites"] == "platform"


def test_shard_output_and_aggregation_use_the_same_selected_modules(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证分片输出与覆盖率汇总校验使用同一组选中模块。

    Args: tmp_path, monkeypatch。
    """
    monkeypatch.setenv("CI_SUITES", "auth")
    monkeypatch.delenv("CI_JOBS", raising=False)
    output = tmp_path / "output"
    write_plan("18", tmp_path / "unused", output)
    matrix = json.loads(output.read_text().splitlines()[0].split("=", 1)[1])
    assert matrix == {
        "include": [{"suite": "rest", "index": 1, "count": 1, "suites": "auth"}]
    }
    reports = tmp_path / "download"
    folder = reports / "backend-1-rest-1"
    folder.mkdir(parents=True)
    (folder / "auth-coverage.xml").write_text("<coverage/>")
    assert verify_backend(reports, "1", "18", {"auth"}) == {}
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(reports, "1", "18", {"auth", "platform"})


def test_act_test_mode_avoids_repeated_database_setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证本地 act 测试模式仅规划单分片以避免重复初始化库。

    Args: tmp_path, monkeypatch。
    """
    monkeypatch.setenv("CI_SUITES", "platform")
    monkeypatch.setenv("ACT", "true")
    monkeypatch.setenv("CI_LOCAL_TEST", "1")
    output = tmp_path / "output"
    write_plan("18", tmp_path / "unused", output)
    matrix = json.loads(output.read_text().splitlines()[0].split("=", 1)[1])
    assert matrix == {
        "include": [
            {"suite": "platform", "index": 1, "count": 1, "suites": "platform"}
        ]
    }


def test_unified_ai_uses_both_module_suites_and_shared_contracts() -> None:
    """验证统一 AI 服务入口改动选中双模块套件及共享契约检查。"""
    scope = plan(["server/services/ai-server/src/ai_server/app.py"])
    assert scope.suites == {"assistant", "knowledge", "platform", "auth"}
    assert scope.should_check_contracts
    assert scope.should_test_wire


def test_ai_server_submodule_tests_and_sources_narrow_scope() -> None:
    """验证 AI 服务子模块测试与源码改动按归属精确收窄范围。"""
    assistant_test = plan(
        ["server/services/ai-server/assistant/tests/unit/test_chat.py"]
    )
    assert assistant_test.suites == {"assistant"}
    assert assistant_test.jobs() == {
        "server-static",
        "server-test",
        "server-coverage",
    }

    knowledge_test = plan(
        ["server/services/ai-server/knowledge/tests/unit/test_chunk.py"]
    )
    assert knowledge_test.suites == {"knowledge"}
    assert not knowledge_test.should_check_contracts
    assert not knowledge_test.should_test_wire

    fixture_change = plan(
        ["server/services/ai-server/assistant/tests/fixtures/sample.json"]
    )
    assert fixture_change.suites == {"assistant"}
    assert fixture_change.should_test_wire

    for source in (
        "server/services/ai-server/src/ai_assistant/app.py",
        "server/services/ai-server/src/knowledge_server/worker.py",
        "server/services/ai-server/knowledge/openapi.json",
        "server/services/ai-server/assistant/migrations/versions/001.py",
    ):
        scoped = plan([source])
        assert scoped.suites == {"assistant", "knowledge"}
        assert scoped.should_check_contracts
        assert scoped.should_test_wire

    exporter = plan(
        ["server/services/ai-server/assistant/scripts/export_management.py"]
    )
    assert exporter.suites == {"assistant", "knowledge", "platform", "auth"}


def test_downloaded_ai_runtime_coverage_is_kept(tmp_path: Path) -> None:
    """验证下载后的 AI 运行时覆盖率报告在汇总时被保留。

    Args: tmp_path。
    """
    for suite in ("assistant", "knowledge", "ai-runtime"):
        (tmp_path / f"{suite}-coverage.xml").write_text("<coverage/>")
    assert (
        verify_backend(tmp_path, "1", "local", {"assistant", "knowledge"}) == {}
    )
    assert (tmp_path / "backend-1-rest-1/ai-runtime-coverage.xml").is_file()


def test_ai_gateway_management_change_selects_assistant_suite() -> None:
    """验证 AI 网关管理配置改动会连带选中 assistant 套件。"""
    scope = plan(
        [
            "server/services/platform-server/src/platform_server/"
            "apps/ai_gateway/management.json"
        ]
    )
    assert {"platform", "assistant"} <= scope.suites


def test_knowledge_preview_contract_change_checks_knowledge_contracts() -> None:
    """验证知识库预览契约改动触发 knowledge 套件与契约检查。"""
    scope = plan(["web/packages/contracts/src/knowledgeSourcePreview.ts"])
    assert "knowledge" in scope.suites
    assert scope.should_check_contracts
    assert "contracts" in scope.jobs()


def test_web_e2e_change_runs_static_and_lint_without_unit_or_audit() -> None:
    """验证前端 E2E 改动仅触发静态与 lint 检查。"""
    scope = plan(["web/e2e/hvac-mode-creation.ts"])
    assert scope.jobs() == {"web-static", "web-lint"}
    assert not scope.pages
    assert not scope.suites


def test_baseline_mode_prints_merge_base(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """验证 baseline 子命令输出与主分支的共同祖先提交。

    Args: tmp_path, monkeypatch, capsys。
    """
    monkeypatch.setattr(ci_scope, "ROOT", tmp_path)
    git = ci_scope.git
    git("init", "-q")
    git("config", "user.name", "CI")
    git("config", "user.email", "ci@example.invalid")
    git("commit", "-qm", "base", "--allow-empty")
    base = git("rev-parse", "HEAD").strip()
    git("update-ref", "refs/remotes/origin/main", base)
    monkeypatch.setattr(ci_scope.sys, "argv", ["ci_scope.py", "baseline"])
    ci_scope.main()
    assert capsys.readouterr().out.strip() == base


def test_nodetools_lockfile_change_triggers_supply_chain_audit() -> None:
    """验证 nodetools 锁文件改动触发供应链审计作业。"""
    scope = plan(
        ["server/services/platform-server/nodetools/package-lock.json"]
    )
    assert scope.should_audit
    assert "supply-chain" in scope.jobs()
