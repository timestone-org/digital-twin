"""主 CI 的并发配额与测试分片完整性。"""

import json
from pathlib import Path

import pytest
from ci.sharding import (
    Shard,
    backend_plan,
    split_tests,
    verify_partition,
    write_plan,
)
from ci.verify_reports import verify_backend, write_timings


def test_backend_plan_fits_the_two_workflow_budgets() -> None:
    for profile, expected in (("18", 6), ("20", 8)):
        plan = backend_plan(profile)
        assert plan.count(Shard("rest", 1, 1)) == 1
        assert [
            shard.index for shard in plan if shard.suite == "platform"
        ] == list(range(1, expected + 1))
        assert len(plan) + 9 == int(profile)


def test_files_stay_together_and_historical_cost_balances_the_shards() -> None:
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
    with pytest.raises(ValueError, match="测试分片"):
        verify_partition(["one", "two"], selected)


def test_coverage_aggregation_rejects_a_missing_artifact(
    tmp_path: Path,
) -> None:
    (tmp_path / "backend-1-rest-1").mkdir()
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(tmp_path, "1", "18")


@pytest.mark.parametrize(
    "suites", [{"collector"}, {"knowledge"}, {"collector", "knowledge"}]
)
def test_single_rest_download_exposes_reports_to_coverage_merge(
    tmp_path: Path, suites: set[str]
) -> None:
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
        ({"collector", "knowledge"}, "collector"),
        ({"collector"}, "knowledge"),
        ({"collector"}, ""),
        ({"collector", "platform"}, "collector"),
    ],
)
def test_flat_download_cannot_hide_missing_or_unexpected_reports(
    tmp_path: Path, suites: set[str], report: str
) -> None:
    path = tmp_path / f"{report or 'collector'}-coverage.xml"
    path.write_text(report)
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(tmp_path, "1", "18", suites)
    assert path.read_text() == report


def test_flat_and_nested_copies_of_the_same_report_are_rejected(
    tmp_path: Path,
) -> None:
    folder = tmp_path / "backend-1-rest-1"
    folder.mkdir()
    for root in (tmp_path, folder):
        (root / "knowledge-coverage.xml").write_text("duplicate")
    with pytest.raises(ValueError, match="产物不齐全"):
        verify_backend(tmp_path, "1", "18", {"knowledge"})


def test_per_suite_timing_directory_updates_each_suite_independently(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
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
