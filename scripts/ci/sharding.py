"""主 CI 的分片计划与覆盖完整性，见 docs/agents/ci-gates.md。"""

import json
import math
import os
import sys
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import TypedDict, cast

# 第一波与后端测试并发的其他作业槽位，汇总作业不占第一波槽位。
JOB_SLOTS: Mapping[str, int] = {
    "server-static": 1,
    "web-static": 1,
    "web-lint": 2,
    "web-test": 3,
    "web-focused": 1,
    "contracts": 1,
    "supply-chain": 1,
}
DEFAULT_OTHER_SLOTS = 9  # 未指定作业列表时预留的并发槽位数
# 轻量后端套件的参考耗时（秒），用于决定是否拆片与均衡分配。
REST_WEIGHTS: Mapping[str, int] = {
    "knowledge": 180,
    "assistant": 160,
    "collector": 95,
    "auth": 75,
    "deployment": 25,
    "lib": 15,
    "llmcore": 15,
    "realtime": 15,
    "hierarchy": 10,
    "timeseries": 5,
    "collectwire": 5,
}
DEFAULT_REST_WEIGHT = 30  # 未登记轻量套件的默认参考耗时（秒）
REST_SPLIT_MIN_WEIGHT = 200  # 触发轻量套件拆分的最小总耗时（秒）
# 核心套件参考负载
SUITE_LOADS: Mapping[str, int] = {"platform": 2600, "opcua": 470}
# 各套件分片上限
MAX_SHARDS: Mapping[str, int] = {"platform": 10, "opcua": 4, "rest": 2}


@dataclass(frozen=True)
class Shard:
    """单个后端测试分片的计划信息。"""

    suite: str
    index: int
    count: int
    suites: str = ""


class Manifest(TypedDict):
    """分片运行记录的收集全集与实跑用例清单。"""

    collected: list[str]
    selected: list[str]


def split_rest_suites(suites: Iterable[str], count: int) -> list[list[str]]:
    """按套件参考耗时将轻量后端均衡分配到多个分片。Args: suites, count。"""
    ordered = sorted(
        set(suites),
        key=lambda name: (-REST_WEIGHTS.get(name, DEFAULT_REST_WEIGHT), name),
    )
    if not 1 <= count <= len(ordered):
        raise ValueError("分片数量必须在 1 和套件数之间")
    buckets: list[list[str]] = [[] for _ in range(count)]
    loads = [0] * count
    for name in ordered:
        index = min(range(count), key=loads.__getitem__)
        buckets[index].append(name)
        loads[index] += REST_WEIGHTS.get(name, DEFAULT_REST_WEIGHT)
    return [sorted(bucket) for bucket in buckets]


def _rest_suites(selected: set[str] | None) -> list[str]:
    """筛选除核心套件外的轻量后端套件列表。Args: selected。"""
    if selected is None:
        return sorted(REST_WEIGHTS)
    return sorted(selected - {"platform", "opcua"})


def _other_slots(jobs: set[str] | None) -> int:
    """计算同期其他作业占用的并发槽位总数。Args: jobs。"""
    if jobs is None:
        return DEFAULT_OTHER_SLOTS
    return sum(JOB_SLOTS.get(job, 0) for job in jobs)


def _allocate_counts(
    budget: int, loads: Mapping[str, int], caps: Mapping[str, int]
) -> dict[str, int]:
    """在总并发预算内将槽位分配给负载更高的套件。

    Args: budget, loads, caps。
    """
    counts = dict.fromkeys(loads, 1)
    while sum(counts.values()) < budget:
        expandable = [name for name in loads if counts[name] < caps[name]]
        if not expandable:
            break
        heaviest = max(
            expandable, key=lambda name: (loads[name] / counts[name], name)
        )
        counts[heaviest] += 1
    return counts


def _active_loads(
    selected: set[str] | None, rest: list[str]
) -> tuple[dict[str, int], dict[str, int]]:
    """计算当前选测套件的参考负载与分片上限。Args: selected, rest。"""
    loads: dict[str, int] = {}
    caps: dict[str, int] = {}
    for suite in ("platform", "opcua"):
        if selected is None or suite in selected:
            loads[suite] = SUITE_LOADS[suite]
            caps[suite] = MAX_SHARDS[suite]
    if rest:
        weight = sum(
            REST_WEIGHTS.get(name, DEFAULT_REST_WEIGHT) for name in rest
        )
        loads["rest"] = weight
        rest_cap = MAX_SHARDS["rest"]
        caps["rest"] = (
            rest_cap
            if len(rest) >= rest_cap and weight > REST_SPLIT_MIN_WEIGHT
            else 1
        )
    return loads, caps


def backend_plan(
    profile: str,
    selected: set[str] | None = None,
    jobs: set[str] | None = None,
) -> list[Shard]:
    """按并发预算与选中作业动态生成后端矩阵。Args: profile, selected, jobs。"""
    rest = _rest_suites(selected)
    loads, caps = _active_loads(selected, rest)
    if not loads:
        return []
    if profile == "local":
        counts = dict.fromkeys(loads, 1)
    else:
        total = {"18": 18, "20": 20}[profile]
        budget = max(len(loads), total - _other_slots(jobs))
        counts = _allocate_counts(budget, loads, caps)
    shards: list[Shard] = []
    for suite in ("platform", "opcua"):
        if suite in counts:
            count = counts[suite]
            shards.extend(
                Shard(suite, index, count, suite)
                for index in range(1, count + 1)
            )
    if "rest" in counts:
        groups = split_rest_suites(rest, counts["rest"])
        shards.extend(
            Shard("rest", index, len(groups), " ".join(group))
            for index, group in enumerate(groups, start=1)
        )
    return shards


def split_tests(
    nodes: Iterable[str], count: int, weights: Mapping[str, float]
) -> list[list[str]]:
    """按文件耗时分配完整测试文件。Args: nodes, count, weights。"""
    files: dict[str, list[str]] = defaultdict(list)
    for node in sorted(nodes):
        files[node.split("::", 1)[0]].append(node)
    if not 1 <= count <= len(files):
        raise ValueError("分片数量必须在 1 和文件数之间")
    known = {name: weights[name] for name in files if weights.get(name, 0) > 0}
    measured = sum(len(files[name]) for name in known)
    per_test = sum(known.values()) / measured if measured else 1.0
    costs = {
        name: known.get(name, len(owned) * per_test)
        for name, owned in files.items()
    }
    shards: list[list[str]] = [[] for _ in range(count)]
    loads = [0.0] * count
    for name in sorted(files, key=lambda name: (-costs[name], name)):
        index = min(range(count), key=loads.__getitem__)
        shards[index].extend(files[name])
        loads[index] += costs[name]
    return shards


def verify_partition(
    collected: Sequence[str], partitions: Iterable[Sequence[str]]
) -> None:
    """确认每条收集到的测试恰好分配一次。Args: collected, partitions。"""
    expected = Counter(collected)
    actual = Counter(node for partition in partitions for node in partition)
    if not expected or expected != actual or max(expected.values()) != 1:
        raise ValueError("测试分片存在遗漏或重复")


def timing_weights(raw: object) -> dict[str, float]:
    """读取有限的正耗时。Args: raw。"""
    if not isinstance(raw, dict):
        return {}
    return {
        name: float(value)
        for name, value in cast("dict[object, object]", raw).items()
        if isinstance(name, str)
        and isinstance(value, (int, float))
        and math.isfinite(value)
        and value > 0
    }


def _load_timings(path: Path) -> dict[str, dict[str, float]]:
    """从分套件目录或合并文件读取历史耗时。Args: path。"""
    if path.is_dir():
        return {
            suite: timing_weights(
                json.loads(file.read_text(encoding="utf-8"))
                if (file := path / f"{suite}.json").is_file()
                else {}
            )
            for suite in ("platform", "opcua")
        }
    history: object = (
        json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    )
    raw = (
        cast("dict[str, object]", history) if isinstance(history, dict) else {}
    )
    return {
        suite: timing_weights(raw.get(suite)) for suite in ("platform", "opcua")
    }


def _planned_jobs() -> set[str] | None:
    """从环境变量读取本轮计划执行的作业名集合。"""
    raw = os.environ.get("CI_JOBS", "").strip()
    if not raw:
        return None
    loaded = json.loads(raw)
    return set(cast("list[str]", loaded))


def write_plan(profile: str, path: Path, output: Path) -> None:
    """固定一轮流水线使用的矩阵和耗时快照。Args: profile, path, output。"""
    timings = _load_timings(path)
    if os.environ.get("ACT") and os.environ.get("CI_LOCAL_TEST") == "1":
        profile = "local"
    matrix = {
        "include": [
            asdict(shard)
            for shard in backend_plan(
                profile,
                set(os.environ["CI_SUITES"].split()),
                _planned_jobs(),
            )
        ]
    }
    with output.open("a", encoding="utf-8") as target:
        target.write(f"backend={json.dumps(matrix, separators=(',', ':'))}\n")
        target.write(f"timings={json.dumps(timings, separators=(',', ':'))}\n")


if __name__ == "__main__":
    _, profile, cache_path, output_path = sys.argv
    write_plan(profile, Path(cache_path), Path(output_path))
