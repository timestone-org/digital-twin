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


@dataclass(frozen=True)
class Shard:
    suite: str
    index: int
    count: int


class Manifest(TypedDict):
    collected: list[str]
    selected: list[str]


def backend_plan(profile: str, selected: set[str] | None = None) -> list[Shard]:
    """按并发档和选中模块生成后端矩阵。Args: profile, selected。"""
    platform_count = {"18": 6, "20": 8, "local": 1}[profile]
    return [
        Shard(suite, index, count)
        for suite, count in (
            ("platform", platform_count),
            ("opcua", 1 if profile == "local" else 2),
            ("rest", 1),
        )
        if selected is None
        or suite in selected
        or (suite == "rest" and selected - {"platform", "opcua"})
        for index in range(1, count + 1)
    ]


def split_tests(
    nodes: Iterable[str], count: int, weights: Mapping[str, float]
) -> list[list[str]]:
    """按文件耗时分配完整测试文件。Args: nodes, count, weights。"""
    files: dict[str, list[str]] = defaultdict(list)
    for node in sorted(nodes):
        files[node.split("::", 1)[0]].append(node)
    if not 1 <= count <= len(files):
        raise ValueError("分片数量必须在 1 和文件数之间")
    # 首轮按文件用例数估重。已知文件的每用例成本给新增文件作参考。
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


def write_plan(profile: str, path: Path, output: Path) -> None:
    """固定一轮流水线使用的矩阵和耗时快照。Args: profile, path, output。"""
    timings = _load_timings(path)
    # act 串行执行，单独选测时避免多次装依赖和建库。
    if os.environ.get("ACT") and os.environ.get("CI_LOCAL_TEST") == "1":
        profile = "local"
    matrix = {
        "include": [
            asdict(shard)
            for shard in backend_plan(
                profile, set(os.environ["CI_SUITES"].split())
            )
        ]
    }
    with output.open("a", encoding="utf-8") as target:
        target.write(f"backend={json.dumps(matrix, separators=(',', ':'))}\n")
        target.write(f"timings={json.dumps(timings, separators=(',', ':'))}\n")


if __name__ == "__main__":
    _, profile, cache_path, output_path = sys.argv
    write_plan(profile, Path(cache_path), Path(output_path))
