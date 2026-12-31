"""验证工具注册表的组装、重名校验、顺序保持与分派契约。"""

import pytest

from llmcore.tools import shapes
from llmcore.tools.ports import UnknownTool
from llmcore.tools.registry import DuplicateTool, registry_of
from llmcore.tools.shapes import ToolSpec


def _spec(name: str) -> ToolSpec:
    """构造指定名称的服务端工具声明。

    Args: name。
    """
    return ToolSpec(
        name=name,
        description="随便",
        parameters=shapes.object_schema({}, []),
        runs_on="server",
    )


class _Source:
    """提供固定工具清单与调用记录的测试工具来源。"""

    def __init__(self, name: str, tools: tuple[str, ...]) -> None:
        """初始化测试工具来源。

        Args: name, tools。
        """
        self._name = name
        self._tools = tools
        self.ran: list[str] = []

    @property
    def name(self) -> str:
        """返回工具来源名称。"""
        return self._name

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回该来源声明的工具规格元组。"""
        return tuple(_spec(one) for one in self._tools)

    async def run(self, name: str, arguments: dict[str, object]) -> object:
        """记录调用名称并返回来源标识。

        Args: name, arguments。
        """
        del arguments
        self.ran.append(name)
        return {"from": self._name}


def test_registration_order_is_the_order_specs_come_out() -> None:
    """验证导出工具规格保持注册来源与声明顺序。"""
    made = registry_of((_Source("甲", ("a", "b")), _Source("乙", ("c",))))

    assert [spec.name for spec in made.specs] == ["a", "b", "c"]


async def test_dispatch_goes_to_the_source_that_declared_it() -> None:
    """验证工具调用仅分派到声明该工具的来源。"""
    first, second = _Source("甲", ("a",)), _Source("乙", ("b",))
    made = registry_of((first, second))

    assert await made.run("b", {}) == {"from": "乙"}
    assert first.ran == []
    assert second.ran == ["b"]


async def test_an_unknown_name_raises_instead_of_returning_nothing() -> None:
    """验证调用未注册工具时抛出未知工具异常。"""
    made = registry_of((_Source("甲", ("a",)),))

    with pytest.raises(UnknownTool):
        await made.run("没这个", {})


def test_two_sources_claiming_one_name_blow_up_at_assembly_time() -> None:
    """验证不同来源声明同名工具时在组装阶段拒绝。"""
    with pytest.raises(DuplicateTool):
        registry_of((_Source("甲", ("a",)), _Source("乙", ("a",))))


def test_specs_of_returns_only_that_sources_share() -> None:
    """验证按来源名称筛选仅返回对应来源的工具规格。"""
    made = registry_of((_Source("甲", ("a", "b")), _Source("乙", ("c",))))

    assert [spec.name for spec in made.specs_of("乙")] == ["c"]


def test_the_schema_helpers_shut_the_door_on_extra_keys() -> None:
    """验证模式辅助函数禁止额外字段并正确设置必填项与类型。"""
    made = shapes.object_schema({"q": shapes.string_schema("问什么")}, ["q"])

    assert made["additionalProperties"] is False
    assert made["required"] == ["q"]
    assert shapes.integer_schema("几条")["type"] == "integer"
    assert (
        shapes.string_array_schema("一批", "一个")["items"]["type"] == "string"
    )
