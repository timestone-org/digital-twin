"""按源文件大小分配 ESLint 的两个分片。"""

import sys
from collections.abc import Iterable
from pathlib import Path

from ci.sharding import split_tests

# 参与 ESLint 分片的文件扩展名
LINT_TYPES = frozenset({".js", ".cjs", ".mjs", ".ts", ".cts", ".mts", ".vue"})


def lint_selection(files: Iterable[str], index: int) -> list[str]:
    """为本分片挑选 ESLint 输入。Args: files, index。"""
    selected = {name for name in files if Path(name).suffix in LINT_TYPES}
    costs = {
        name: Path(name).stat().st_size
        * (3 if name.startswith("app/src/") else 1)
        for name in selected
    }
    return split_tests(selected, 2, costs)[index - 1]


if __name__ == "__main__":
    selection = lint_selection(sys.stdin.read().split("\0"), int(sys.argv[1]))
    sys.stdout.write("\0".join(selection) + "\0")
