"""验证协议依赖库隔离在各自驱动目录内的架构契约。

设计依据见 ADR-0011。
"""

import ast
from pathlib import Path

# 采集服务源码根目录
SOURCE_ROOT = Path(__file__).resolve().parents[2] / "src" / "collector_server"
DRIVERS_ROOT = SOURCE_ROOT / "apps" / "collect" / "drivers"  # 驱动根目录
PROTOCOL_PACKAGES = {  # 协议包与允许所在驱动目录映射
    "asyncua": DRIVERS_ROOT / "opcua",
    "pymodbus": DRIVERS_ROOT / "modbus_tcp",
    "snap7": DRIVERS_ROOT / "s7",
}
FORBIDDEN_ALIASES = frozenset({"s7"})  # 禁止在服务内导入的协议别名集合


def _imports(path: Path) -> set[str]:
    """提取指定源码文件的导入模块名集合。

    Args: path。
    """
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            names.add(node.module)
    return names


def _offenders() -> list[str]:
    """收集在对应驱动目录外导入协议包的违规记录。"""
    return [
        f"{path.name}:{module}"
        for path in sorted(SOURCE_ROOT.rglob("*.py"))
        for module in _imports(path)
        if (root := module.split(".")[0]) in PROTOCOL_PACKAGES
        if PROTOCOL_PACKAGES[root] not in path.parents
    ]


def test_protocol_library_stays_inside_its_driver_directory() -> None:
    """验证协议依赖库与禁用别名仅出现在授权驱动目录内。"""
    assert _offenders() == []
    alias_hits = [
        f"{path.name}:{module}"
        for path in sorted(SOURCE_ROOT.rglob("*.py"))
        for module in _imports(path)
        if module.split(".")[0] in FORBIDDEN_ALIASES
    ]
    assert alias_hits == []


def test_the_driver_directory_is_where_the_protocol_lives() -> None:
    """验证各协议驱动目录均真实导入了对应的协议库。"""
    for package, driver_dir in PROTOCOL_PACKAGES.items():
        inside = {
            module
            for path in sorted(driver_dir.rglob("*.py"))
            for module in _imports(path)
            if module.split(".")[0] == package
        }
        assert inside
