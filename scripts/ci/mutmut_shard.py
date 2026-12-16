"""按源文件字节数均分 mutmut 变异目标，确保全集无遗漏无重复。"""

import sys
from collections.abc import Mapping
from pathlib import Path

from ci.sharding import verify_partition


def discover_module_weights(
    src_root: Path, package_rel: Path
) -> dict[str, int]:
    """收集目录下可变异模块的通配模式与字节权重。

    Args: src_root, package_rel。
    """
    base = src_root / package_rel
    weights: dict[str, int] = {}
    for path in sorted(base.rglob("*.py")):
        if "__pycache__" in path.parts or path.name == "__init__.py":
            continue
        module = ".".join(path.relative_to(src_root).with_suffix("").parts)
        weights[f"{module}.*"] = max(path.stat().st_size, 1)
    if not weights:
        raise ValueError(f"未找到可变异的 Python 模块：{base}")
    return weights


def select_shard_patterns(
    weights: Mapping[str, int], index: int, count: int
) -> list[str]:
    """按文件字节贪心均衡分配，并校验分片覆盖全集。

    Args: weights, index, count。
    """
    ordered = sorted(weights, key=lambda name: (-weights[name], name))
    if not 1 <= index <= count <= len(ordered):
        raise ValueError("变异分片编号与总数超出模块数量范围")
    shards: list[list[str]] = [[] for _ in range(count)]
    loads = [0] * count
    for pattern in ordered:
        slot = min(range(count), key=loads.__getitem__)
        shards[slot].append(pattern)
        loads[slot] += weights[pattern]
    verify_partition(ordered, shards)
    return sorted(shards[index - 1])


if __name__ == "__main__":
    _, src_arg, package_arg, index_arg, count_arg = sys.argv
    discovered = discover_module_weights(Path(src_arg), Path(package_arg))
    for item in select_shard_patterns(
        discovered, int(index_arg), int(count_arg)
    ):
        sys.stdout.write(f"{item}\n")
