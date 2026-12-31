"""校验 CI 分片产物，按 JUnit 耗时更新下一轮的分片权重。"""

import json
import os
import shutil
import sys
from collections import defaultdict
from collections.abc import Mapping
from pathlib import Path
from typing import cast

from check_pytest_run import read_junit
from ci.sharding import Manifest, Shard, backend_plan, verify_partition


def backend_report(folder: Path) -> tuple[Manifest, dict[str, float]]:
    """检查测试清单、实际用例数和覆盖数据。Args: folder。"""
    manifest = cast(
        "Manifest", json.loads((folder / "manifest.json").read_text())
    )
    cases = list(read_junit(folder / "junit.xml").iter("testcase"))
    if not manifest["selected"] or len(cases) != len(manifest["selected"]):
        raise ValueError(f"测试分片的运行数量与清单不一致：{folder}")
    if not (folder / "coverage.data").stat().st_size:
        raise ValueError(f"缺少覆盖率数据：{folder}")
    timings: dict[str, float] = defaultdict(float)
    for case in cases:
        filename = case.attrib["file"]
        timings[filename] += float(case.attrib["time"])
    return manifest, dict(timings)


def verify_backend(
    reports: Path,
    attempt: str,
    profile: str,
    suites: set[str] | None = None,
    jobs: set[str] | None = None,
) -> dict[str, dict[str, float]]:
    """核对后端实际产物与计划。

    Args: reports, attempt, profile, suites, jobs。
    """
    collected: dict[str, list[str]] = {}
    partitions: dict[str, list[list[str]]] = defaultdict(list)
    timings: dict[str, dict[str, float]] = defaultdict(dict)
    shards = backend_plan(profile, suites, jobs)
    if len(shards) == 1:
        _normalize_single_download(reports, shards[0], attempt)
    verify_folders(
        reports, {backend_folder(attempt, shard) for shard in shards}
    )
    for shard in shards:
        folder = reports / backend_folder(attempt, shard)
        if shard.suite == "rest":
            _verify_rest_folder(folder, set(shard.suites.split()))
            continue
        manifest, weights = backend_report(folder)
        suite = shard.suite
        if (
            collected.setdefault(suite, manifest["collected"])
            != manifest["collected"]
        ):
            raise ValueError(f"各 runner 收集到的测试不同：{folder}")
        partitions[suite].append(manifest["selected"])
        timings[suite].update(weights)
    for suite, selected in partitions.items():
        verify_partition(collected[suite], selected)
    return dict(timings)


def _expected_rest_reports(suites: set[str]) -> set[str]:
    """返回轻量后端套件集合对应的预期覆盖率报告文件名。Args: suites。"""
    expected = {f"{suite}-coverage.xml" for suite in suites}
    if "assistant" in suites:
        expected.add("ai-runtime-coverage.xml")
    return expected


def _verify_rest_folder(folder: Path, suites: set[str]) -> None:
    """确认每个 rest 分片目录中的覆盖率 XML 齐全且非空。

    Args: folder, suites。
    """
    entries = list(folder.iterdir())
    expected = _expected_rest_reports(suites)
    if {entry.name for entry in entries} != expected or any(
        not entry.is_file() or not entry.stat().st_size for entry in entries
    ):
        raise ValueError(f"测试分片产物不齐全或重复：{folder}")


def backend_folder(attempt: str, shard: Shard) -> str:
    """后端作业的产物目录。Args: attempt, shard。"""
    return f"backend-{attempt}-{shard.suite}-{shard.index}"


def _expected_shard_files(shard: Shard) -> set[str]:
    """单个后端分片制品内预期存在的全部文件名。Args: shard。"""
    if shard.suite == "rest":
        return _expected_rest_reports(set(shard.suites.split()))
    return {"coverage.data", "manifest.json", "junit.xml"}


def _normalize_single_download(
    reports: Path, shard: Shard, attempt: str
) -> None:
    """统一单个后端制品的解压目录（rest 与单分片 platform/opcua 均适用）。

    Args: reports, shard, attempt。
    """
    folder = reports / backend_folder(attempt, shard)
    if folder.is_dir():
        return
    entries = list(reports.iterdir())
    expected = _expected_shard_files(shard)
    if {entry.name for entry in entries} != expected or any(
        not entry.is_file() or not entry.stat().st_size for entry in entries
    ):
        raise ValueError(f"测试分片产物不齐全或重复：{reports}")
    folder.mkdir()
    for entry in entries:
        entry.rename(folder / entry.name)


def verify_folders(reports: Path, expected: set[str]) -> None:
    """检查作业产物齐备。Args: reports, expected。"""
    if {entry.name for entry in reports.iterdir()} != expected:
        raise ValueError(f"测试分片产物不齐全或重复：{reports}")


def prepare_web_merge(
    reports: Path, attempt: str, inventory: Path, output: Path
) -> None:
    """核对 Vitest 文件全集。

    Args: reports, attempt, inventory, output。
    """
    expected = {f"web-{attempt}-{index}" for index in range(1, 4)}
    verify_folders(reports, expected)
    catalog = cast("list[dict[str, str]]", json.loads(inventory.read_text()))
    collected = [
        Path(item["file"]).relative_to(Path.cwd()).as_posix()
        for item in catalog
    ]
    partitions: list[list[str]] = []
    output.mkdir()
    for name in sorted(expected):
        folder = reports / name
        suites = list(read_junit(folder / "junit.xml").iter("testsuite"))
        partitions.append([suite.attrib["name"] for suite in suites])
        if not suites or any(
            suite.get("skipped", "0") != "0" for suite in suites
        ):
            raise ValueError(f"Vitest 分片为空或包含跳过的用例：{name}")
        shutil.copyfile(folder / "blob.json", output / f"{name}.json")
    verify_partition(collected, partitions)


def write_timings(
    destination: Path, timings: Mapping[str, Mapping[str, float]]
) -> None:
    """按套件文件或单文件写入分片耗时。Args: destination, timings。"""
    if destination.suffix == ".json":
        destination.write_text(json.dumps(timings), encoding="utf-8")
        return
    destination.mkdir(parents=True, exist_ok=True)
    for suite, weights in timings.items():
        if weights:
            (destination / f"{suite}.json").write_text(
                json.dumps(weights), encoding="utf-8"
            )


if __name__ == "__main__":
    _, kind, reports_path, attempt, source, destination = sys.argv
    if kind == "backend":
        raw_jobs = os.environ.get("CI_JOBS", "").strip()
        planned_jobs = (
            set(cast("list[str]", json.loads(raw_jobs))) if raw_jobs else None
        )
        profile = (
            "local"
            if os.environ.get("ACT") and os.environ.get("CI_LOCAL_TEST") == "1"
            else source
        )
        timings = verify_backend(
            Path(reports_path),
            attempt,
            profile,
            set(os.environ["CI_SUITES"].split()),
            planned_jobs,
        )
        write_timings(Path(destination), timings)
    elif kind == "web":
        prepare_web_merge(
            Path(reports_path), attempt, Path(source), Path(destination)
        )
    else:
        raise ValueError(f"未知的报告类型：{kind}")
