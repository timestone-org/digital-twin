"""验证检索策略集合仅在统一装配模块中构造。"""

import re
from pathlib import Path

import knowledge_server

# 匹配检索策略直接装配调用
_BUILDS_STRATEGIES = re.compile(r"(?<![A-Za-z_])build_strategies\(")

# 允许调用 build_strategies 的模块集合
_HOMES = {
    "apps/knowledge/services/assembly.py",
    "apps/knowledge/services/retrieval/registry.py",
    "apps/knowledge/services/retrieval/__init__.py",
}


def _sources() -> list[Path]:
    """列出知识服务包内的全部源码文件。"""
    root = Path(knowledge_server.__file__).parent
    return sorted(root.rglob("*.py"))


def test_only_the_assembly_module_builds_strategies() -> None:
    """验证除装配模块外不存在其他直接构造检索策略集的源码。"""
    root = Path(knowledge_server.__file__).parent
    offenders = [
        one.relative_to(root).as_posix()
        for one in _sources()
        if _BUILDS_STRATEGIES.search(one.read_text(encoding="utf-8"))
        and one.relative_to(root).as_posix() not in _HOMES
    ]
    assert not offenders, (
        f"这几处绕过装配入口调用 build_strategies：{offenders}；"
        "改走 assembly.strategies_of"
    )
