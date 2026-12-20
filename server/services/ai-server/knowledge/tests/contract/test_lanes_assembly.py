"""验证检索通道集合仅在统一装配模块中构造。"""

import re
from pathlib import Path

import knowledge_server

_BUILDS_LANES = re.compile(r"(?<![A-Za-z_])Lanes\(")  # 匹配 Lanes 构造调用

_HOME = "apps/knowledge/services/assembly.py"  # 允许构造 Lanes 的模块


def _sources() -> list[Path]:
    """列出知识服务包内的全部源码文件。"""
    root = Path(knowledge_server.__file__).parent
    return sorted(root.rglob("*.py"))


def test_only_the_assembly_module_builds_lanes() -> None:
    """验证除装配模块外不存在其他构造 Lanes 的源码。"""
    root = Path(knowledge_server.__file__).parent
    offenders = [
        one.relative_to(root).as_posix()
        for one in _sources()
        if _BUILDS_LANES.search(one.read_text(encoding="utf-8"))
        and one.relative_to(root).as_posix() != _HOME
    ]
    assert (
        not offenders
    ), f"这几处自己装了 Lanes：{offenders}；改走 assembly.lanes_of"
