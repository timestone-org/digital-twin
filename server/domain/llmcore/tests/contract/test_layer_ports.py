"""验证各层扩展点的再导出完整性、协议可检测性与领域隔离契约。"""

import importlib
import pathlib
from types import ModuleType

import pytest

# 受控的层包名称
LAYERS = ("turn", "tools", "output", "intent", "reflection", "rerank")

PROTOCOLS = (  # 需支持运行期检查的协议
    ("turn", "Responder"),
    ("tools", "ToolProvider"),
    ("reflection", "Verifier"),
    ("rerank", "Reranker"),
)

FORBIDDEN = ("ai_assistant", "knowledge_server")  # 禁止依赖的消费方名称

# llmcore 源码根目录
SRC = pathlib.Path(__file__).resolve().parents[2] / "src" / "llmcore"


def _package(layer: str) -> ModuleType:
    """按名称加载对应的层包模块。

    Args: layer。
    """
    return importlib.import_module(f"llmcore.{layer}")


@pytest.mark.parametrize("layer", LAYERS)
def test_every_reexported_name_actually_resolves(layer: str) -> None:
    """验证各层声明的再导出名称均可正常解析。

    Args: layer。
    """
    package = _package(layer)
    listed: list[str] = list(vars(package).get("__all__", []))
    missing = [name for name in listed if not hasattr(package, name)]
    assert missing == []


@pytest.mark.parametrize(("layer", "name"), PROTOCOLS)
def test_every_protocol_is_runtime_checkable(layer: str, name: str) -> None:
    """验证各层协议均支持运行期类型检查。

    Args: layer, name。
    """
    found = getattr(_package(layer), name)
    assert getattr(found, "_is_runtime_protocol", False)


def test_the_engine_never_imports_either_consumer() -> None:
    """验证领域包源码不导入任何消费方服务。"""
    guilty = [
        str(path.relative_to(SRC))
        for path in SRC.rglob("*.py")
        for word in FORBIDDEN
        if f"import {word}" in path.read_text(encoding="utf-8")
        or f"from {word}" in path.read_text(encoding="utf-8")
    ]
    assert guilty == []


def test_no_logger_or_event_name_is_branded_with_one_consumer() -> None:
    """验证日志器名称不包含特定消费方标识。"""
    branded = [
        str(path.relative_to(SRC))
        for path in SRC.rglob("*.py")
        if 'get_logger("assistant' in path.read_text(encoding="utf-8")
        or 'get_logger("knowledge' in path.read_text(encoding="utf-8")
    ]
    assert branded == []
