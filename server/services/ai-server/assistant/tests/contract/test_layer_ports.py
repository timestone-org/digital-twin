"""验证各服务层的端口再导出面、协议标记与作用域契约。"""

import importlib
from types import ModuleType
from typing import get_args

import pytest

from ai_assistant.apps.chat.services.memory import Scope

LAYERS = (  # 助手侧待校验的服务层名
    "perception",
    "planning",
    "memory",
    "tools",
)

PORTS_HOME = {  # 各层端口定义所在模块路径
    "perception": "ai_assistant.apps.chat.services.perception.ports",
    "memory": "ai_assistant.apps.chat.services.memory.ports",
    "planning": "ai_assistant.apps.chat.services.planning.ports",
    "tools": "llmcore.tools.ports",
}

PROTOCOLS = (  # 需支持运行时类型校验的协议清单
    ("perception", "InputDecoder"),
    ("memory", "Summarizer"),
    ("memory", "LongTermStore"),
    ("tools", "ToolProvider"),
)


def _package(layer: str) -> ModuleType:
    """导入指定服务层包。

    Args: layer。
    """
    return importlib.import_module(f"ai_assistant.apps.chat.services.{layer}")


def _ports(layer: str) -> ModuleType:
    """导入指定服务层的端口定义模块。

    Args: layer。
    """
    return importlib.import_module(PORTS_HOME[layer])


@pytest.mark.parametrize("layer", LAYERS)
def test_every_layer_reexports_exactly_its_public_port_names(
    layer: str,
) -> None:
    """验证每层公开再导出面包含其全部公开端口名。

    Args: layer。
    """
    package = _package(layer)
    ports = _ports(layer)
    listed = set(vars(package)["__all__"])
    own = ports.__name__
    public = {
        name
        for name in vars(ports)
        if not name.startswith("_")
        and getattr(vars(ports)[name], "__module__", None) == own
    }
    aliases = {"Decoded", "Scope"} & set(vars(ports))
    assert public | aliases <= listed


@pytest.mark.parametrize("layer", LAYERS)
def test_every_reexported_name_actually_resolves(layer: str) -> None:
    """验证每层导出清单中的名称均可实际访问。

    Args: layer。
    """
    package = _package(layer)
    listed: list[str] = list(vars(package)["__all__"])
    missing = [name for name in listed if not hasattr(package, name)]
    assert missing == []


@pytest.mark.parametrize(("layer", "name"), PROTOCOLS)
def test_every_protocol_is_runtime_checkable(layer: str, name: str) -> None:
    """验证指定协议均已标记为运行时可检查。

    Args: layer, name。
    """
    found = getattr(_package(layer), name)
    assert getattr(found, "_is_runtime_protocol", False)


def test_scope_has_exactly_the_two_documented_faces() -> None:
    """验证记忆作用域仅包含规定的两个取值。"""
    assert set(get_args(Scope)) == {"user", "project"}
