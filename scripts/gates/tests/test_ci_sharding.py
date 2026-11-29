"""主 CI 的并发配额与测试分片完整性。"""

from pathlib import Path

import pytest
from ci.sharding import Shard, backend_plan, split_tests, verify_partition
from ci.verify_reports import verify_backend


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
