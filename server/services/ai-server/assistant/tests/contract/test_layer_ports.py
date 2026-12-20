"""验证各服务层的端口再导出面、协议标记与收窄契约。"""

import importlib
from types import ModuleType
from typing import get_args

import pytest

from ai_assistant.apps.chat.services.intent import Allowed
from ai_assistant.apps.chat.services.memory import Scope
from ai_assistant.apps.chat.services.reflection import Verdict

LAYERS = (  # 助手侧待校验的服务层名
    "perception",
    "intent",
    "planning",
    "memory",
    "tools",
    "reflection",
)

PORTS_HOME = {  # 各层端口定义所在模块路径
    "perception": "ai_assistant.apps.chat.services.perception.ports",
    "memory": "ai_assistant.apps.chat.services.memory.ports",
    "planning": "ai_assistant.apps.chat.services.planning.ports",
    "intent": "llmcore.intent.ports",
    "tools": "llmcore.tools.ports",
    "reflection": "llmcore.reflection.ports",
}

PROTOCOLS = (  # 需支持运行时类型校验的协议清单
    ("perception", "InputDecoder"),
    ("intent", "Gate"),
    ("memory", "ShortTermStore"),
    ("memory", "Summarizer"),
    ("memory", "LongTermStore"),
    ("tools", "ToolProvider"),
    ("reflection", "Verifier"),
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
    aliases = {"Decoded", "Scope", "Verdict"} & set(vars(ports))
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


def test_narrowing_tools_can_only_shrink_the_set() -> None:
    """验证收窄工具集合时仅保留交集且不影响原范围。"""
    start = Allowed(tools=frozenset({"a", "b"}), skills=frozenset({"s"}))
    got = start.keep_tools(frozenset({"b", "c"}))
    assert got.tools == frozenset({"b"})
    assert got.tools <= start.tools


def test_narrowing_skills_leaves_the_tool_set_alone() -> None:
    """验证收窄技能集合时不影响工具集合。"""
    start = Allowed(tools=frozenset({"a"}), skills=frozenset({"s", "t"}))
    got = start.keep_skills(frozenset({"t"}))
    assert got.skills == frozenset({"t"})
    assert got.tools == start.tools


def test_scope_has_exactly_the_two_documented_faces() -> None:
    """验证记忆作用域仅包含规定的两个取值。"""
    assert set(get_args(Scope)) == {"user", "project"}


def test_verdict_has_no_undecided_face() -> None:
    """验证验证结论集合仅包含规定的确定取值。"""
    assert set(get_args(Verdict)) == {"ok", "warn", "failed"}
