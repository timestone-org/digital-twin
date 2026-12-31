"""定义工具来源与工具执行入口的协议与异常。"""

from typing import Any, Protocol, runtime_checkable

from llmcore.tools.shapes import ToolSpec


@runtime_checkable
class ServerToolRunner(Protocol):
    """定义服务端工具调用入口协议。"""

    async def __call__(self, name: str, arguments: dict[str, Any]) -> Any:
        """执行指定名称的服务端工具。

        Args: name, arguments。
        """
        ...


@runtime_checkable
class BudgetedToolRunner(Protocol):
    """定义支持按回执预算执行的工具入口协议。"""

    async def run_with_budget(
        self, name: str, arguments: dict[str, Any], max_chars: int
    ) -> Any:
        """按给定字符预算执行指定工具。

        Args: name, arguments, max_chars。
        """
        ...


class UnknownTool(LookupError):
    """表示来源中不存在指定名称的工具。"""


class RunsElsewhere(RuntimeError):
    """表示工具存在但不在当前执行侧运行。"""


@runtime_checkable
class ToolProvider(Protocol):
    """定义一组工具规格与执行能力的来源协议。"""

    @property
    def name(self) -> str:
        """返回工具来源在注册表中的只读名称。"""
        ...

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回当前来源可用的工具规格列表。"""
        ...

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """执行指定名称的工具。

        Args: name, arguments。
        """
        ...
