"""主 CI 的并发配额与测试分片完整性。"""

import json
from pathlib import Path

import pytest
from ci.mutmut_shard import discover_module_weights, select_shard_patterns
from ci.sharding import (
    Shard,
    backend_plan,
    split_rest_suites,
    split_tests,
    verify_partition,
    write_plan,
)
from ci.verify_reports import verify_backend, write_timings


def test_backend_plan_fits_the_two_workflow_budgets() -> None:
    """验证后端分片计划符合两档工作流并发配额。"""
    expected = {
        "18": {"platform": 6, "opcua": 1, "rest": 2},
        "20": {"platform": 7, "opcua": 2, "rest": 2},
    }
    for profile, target in expected.items():
        plan = backend_plan(profile)
        counts = {
            suite: sum(1 for shard in plan if shard.suite == suite)
            for suite in target
        }
        assert counts == target
        assert len(plan) + 9 == int(profile)
        rest_shards = [shard for shard in plan if shard.suite == "rest"]
        assert [shard.index for shard in rest_shards] == [1, 2]
        assert all(shard.count == 2 for shard in rest_shards)


def test_dynamic_backend_plan_uses_idle_slots_on_scoped_runs() -> None:
    """验证选测运行会利用空闲槽位动态分配后端分片。"""
    platform_jobs = {
        "server-static",
        "server-test",
        "server-coverage",
        "contracts",
    }
    platform_shards = backend_plan("18", {"platform"}, platform_jobs)
    assert len(platform_shards) == 10
    assert [shard.index for shard in platform_shards] == list(range(1, 11))

    opcua_shards = backend_plan("18", {"opcua"}, platform_jobs)
    assert len(opcua_shards) == 4

    ai_shards = backend_plan(
        "18", {"assistant", "knowledge"}, platform_jobs | {"web-focused"}
    )
    assert [(s.suite, s.index, s.count, s.suites) for s in ai_shards] == [
        ("rest", 1, 2, "knowledge"),
        ("rest", 2, 2, "assistant"),
    ]

    light_shards = backend_plan("18", {"auth"}, platform_jobs)
    assert light_shards == [Shard("rest", 1, 1, "auth")]


def test_split_rest_suites_balances_heavy_suites_across_two_shards() -> None:
    """验证其余套件拆分时可将重型套件均衡分到两个分片。"""
    groups = split_rest_suites(
        {
            "knowledge",
            "assistant",
            "collector",
            "auth",
            "deployment",
            "lib",
            "llmcore",
            "realtime",
            "hierarchy",
            "timeseries",
            "collectwire",
        },
        2,
    )
    assert len(groups) == 2
    assert set(groups[0]).isdisjoint(groups[1])
    assert "knowledge" in groups[0]
    assert "assistant" in groups[1]
    assert len(groups[0]) + len(groups[1]) == 11


def test_verify_backend_checks_every_split_rest_shard_folder(
    tmp_path: Path,
) -> None:
    """验证后端汇总校验覆盖所有拆分后的 rest 分片目录。

    Args: tmp_path。
    """
    jobs = {"server-static", "server-test", "server-coverage", "contracts"}
    suites = {"assistant", "knowledge"}
    first = tmp_path / "backend-1-rest-1"
    second = tmp_path / "backend-1-rest-2"
    first.mkdir()
    second.mkdir()
    (first / "knowledge-coverage.xml").write_text("<coverage/>")
    (second / "assistant-coverage.xml").write_text("<coverage/>")
    (second / "ai-runtime-coverage.xml").write_text("<coverage/>")
    assert verify_backend(tmp_path, "1", "18", suites, jobs) == {}

    (second / "ai-runtime-coverage.xml").unlink()
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(tmp_path, "1", "18", suites, jobs)


def test_mutmut_shard_covers_every_opcua_runtime_module_once() -> None:
    """验证变异测试分片不重不漏覆盖全部 OPC UA 运行时模块。"""
    src_root = Path(__file__).resolve().parents[3] / (
        "server/services/opcua-server/src"
    )
    weights = discover_module_weights(
        src_root, Path("opcua_server/apps/instance/runtime")
    )
    shards = [select_shard_patterns(weights, index, 3) for index in range(1, 4)]
    assert all(shards)
    verify_partition(sorted(weights), shards)
    assert "opcua_server.apps.instance.runtime.instance.*" in {
        item for shard in shards for item in shard
    }


def test_files_stay_together_and_historical_cost_balances_the_shards() -> None:
    """验证测试分片按文件聚合且依据历史耗时均衡且结果确定。"""
    nodes = [
        "tests/slow.py::a",
        "tests/slow.py::b",
        "tests/fast.py::c",
        "tests/mid.py::d",
        "tests/fresh.py::e",
    ]
    weights = {"tests/slow.py": 8.0, "tests/fast.py": 1.0, "tests/mid.py": 4.0}
    left, right = split_tests(nodes, 2, weights)
    assert set(left) == {"tests/slow.py::a", "tests/slow.py::b"}
    assert [left, right] == split_tests(reversed(nodes), 2, weights)
    verify_partition(nodes, [left, right])


@pytest.mark.parametrize("selected", [[["one"], ["one", "two"]], [["one"]]])
def test_incomplete_or_overlapping_partition_fails(
    selected: list[list[str]],
) -> None:
    """验证遗漏或重叠的测试分片划分会被拒绝。

    Args: selected。
    """
    with pytest.raises(ValueError, match="测试分片"):
        verify_partition(["one", "two"], selected)


def test_coverage_aggregation_rejects_a_missing_artifact(
    tmp_path: Path,
) -> None:
    """验证覆盖率汇总检测到缺失分片产物时会失败。

    Args: tmp_path。
    """
    (tmp_path / "backend-1-rest-1").mkdir()
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(tmp_path, "1", "18")


@pytest.mark.parametrize(
    "suites", [{"collector"}, {"knowledge"}, {"collector", "auth"}]
)
def test_single_rest_download_exposes_reports_to_coverage_merge(
    tmp_path: Path, suites: set[str]
) -> None:
    """验证单 rest 分片扁平下载的报告会归整至覆盖率合并目录。

    Args: tmp_path, suites。
    """
    for suite in suites:
        (tmp_path / f"{suite}-coverage.xml").write_text(suite)

    assert verify_backend(tmp_path, "2", "18", suites) == {}
    folder = tmp_path / "backend-2-rest-1"
    for suite in suites:
        assert (folder / f"{suite}-coverage.xml").read_text() == suite
    assert verify_backend(tmp_path, "2", "18", suites) == {}


@pytest.mark.parametrize(
    ("suites", "report"),
    [
        ({"collector", "auth"}, "collector"),
        ({"collector"}, "knowledge"),
        ({"collector"}, ""),
        ({"collector", "platform"}, "collector"),
    ],
)
def test_flat_download_cannot_hide_missing_or_unexpected_reports(
    tmp_path: Path, suites: set[str], report: str
) -> None:
    """验证扁平下载不能掩盖缺失或预期外的覆盖率报告。

    Args: tmp_path, suites, report。
    """
    path = tmp_path / f"{report or 'collector'}-coverage.xml"
    path.write_text(report)
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(tmp_path, "1", "18", suites)
    assert path.read_text() == report


def test_flat_and_nested_copies_of_the_same_report_are_rejected(
    tmp_path: Path,
) -> None:
    """验证同时存在扁平与嵌套副本的报告会被判定为异常。

    Args: tmp_path。
    """
    folder = tmp_path / "backend-1-rest-1"
    folder.mkdir()
    for root in (tmp_path, folder):
        (root / "knowledge-coverage.xml").write_text("duplicate")
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(tmp_path, "1", "18", {"knowledge"})


def test_per_suite_timing_directory_updates_each_suite_independently(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证按套件存放的耗时目录可独立更新并合并输出。

    Args: tmp_path, monkeypatch。
    """
    timings_dir = tmp_path / ".ci-test-timings"
    write_timings(timings_dir, {"platform": {"tests/a.py": 4.2}})
    write_timings(timings_dir, {"opcua": {"tests/b.py": 1.5}})
    monkeypatch.setenv("CI_SUITES", "platform opcua")
    output = tmp_path / "github_output"
    write_plan("18", timings_dir, output)
    lines = dict(line.split("=", 1) for line in output.read_text().splitlines())
    loaded = json.loads(lines["timings"])
    assert loaded == {
        "platform": {"tests/a.py": 4.2},
        "opcua": {"tests/b.py": 1.5},
    }


@pytest.mark.parametrize("suite", ["platform", "opcua"])
def test_single_sharded_suite_flat_download_is_normalized(
    tmp_path: Path, suite: str
) -> None:
    """验证单分片套件的扁平产物下载会被规范化并提取耗时。

    Args: tmp_path, suite。
    """
    (tmp_path / "coverage.data").write_text("data", encoding="utf-8")
    (tmp_path / "manifest.json").write_text(
        json.dumps(
            {
                "collected": ["tests/unit/test_a.py::test_ok"],
                "selected": ["tests/unit/test_a.py::test_ok"],
            }
        ),
        encoding="utf-8",
    )
    (tmp_path / "junit.xml").write_text(
        '<testsuite tests="1"><testcase file="tests/unit/test_a.py" '
        'name="test_ok" time="0.5"/></testsuite>',
        encoding="utf-8",
    )
    timings = verify_backend(tmp_path, "1", "local", {suite})
    assert timings == {suite: {"tests/unit/test_a.py": 0.5}}
    folder = tmp_path / f"backend-1-{suite}-1"
    assert (folder / "coverage.data").is_file()
    assert (folder / "manifest.json").is_file()
    assert (folder / "junit.xml").is_file()


def test_single_sharded_suite_rejects_incomplete_flat_download(
    tmp_path: Path,
) -> None:
    """验证单分片套件的扁平产物不完整时会报错。

    Args: tmp_path。
    """
    (tmp_path / "coverage.data").write_text("data", encoding="utf-8")
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(tmp_path, "1", "local", {"platform"})
