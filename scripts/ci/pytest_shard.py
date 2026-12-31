"""按测试文件分片 pytest 收集结果，并记录分配清单。"""

import json
import os
from pathlib import Path

import pytest
from ci.sharding import Manifest, split_tests, timing_weights


class TestShard:
    """每次 pytest 会话只运行指定分片。"""

    def __init__(self, index: int, count: int, output: Path) -> None:
        """初始化测试分片参数与清单输出路径。

        Args: index, count, output。
        """
        self.index = index
        self.count = count
        self.output = output

    def pytest_collection_modifyitems(
        self, config: pytest.Config, items: list[pytest.Item]
    ) -> None:
        """记录收集与实跑的测试标识。Args: config, items。"""
        nodes = sorted(item.nodeid for item in items)
        weights = timing_weights(json.loads(os.environ["CI_SUITE_TIMINGS"]))
        selected = set(split_tests(nodes, self.count, weights)[self.index - 1])
        manifest: Manifest = {"collected": nodes, "selected": sorted(selected)}
        self.output.write_text(json.dumps(manifest))
        config.hook.pytest_deselected(
            items=[item for item in items if item.nodeid not in selected]
        )
        items[:] = [item for item in items if item.nodeid in selected]


def pytest_configure(config: pytest.Config) -> None:
    """安装本作业的测试分片。Args: config。"""
    index = int(os.environ["CI_SHARD_INDEX"])
    count = int(os.environ["CI_SHARD_COUNT"])
    path = Path(os.environ["CI_SHARD_MANIFEST"])
    config.pluginmanager.register(TestShard(index, count, path))
