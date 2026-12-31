"""外部 MCP 工具提供方：对外提供规范命名、权限筛选与只读调用。

写操作工具不直接在此执行，须经确认与独立授权后由客户端待续流程处理。
"""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from ai_assistant.apps.chat.services.tools.mcp_policy import (
    McpWritePolicy,
    authorize,
)
from ai_assistant.mcp_settings import MAX_TOOL_NAME_LENGTH
from ai_assistant.upstream.mcp import McpCatalog, McpToolInfo
from llmcore.tools.ports import UnknownTool
from llmcore.tools.shapes import ToolSpec

PREFIX = "mcp"  # 工具规范名前缀
PROVIDER = "mcp"  # 注册表中的来源名
_DOT = "."  # 规范名段分隔符
# 服务名与工具名合法字符模式
_SEGMENT = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$")
_WIRE_DOT = "__"  # 禁用连续下划线标记
_SEGMENTS = 3  # 规范名段数


class BadToolName(ValueError):
    """外部工具名不符合安全命名规则。"""


def canonical_name(server: str, tool: str) -> str:
    """构造并校验外部工具规范名。Args: server, tool。"""
    for segment in (server, tool):
        if not _SEGMENT.fullmatch(segment) or _WIRE_DOT in segment:
            raise BadToolName(
                f"MCP 名字里不许出现点号或连续下划线：{server}/{tool}"
            )
    name = f"{PREFIX}{_DOT}{server}{_DOT}{tool}"
    if len(name) > MAX_TOOL_NAME_LENGTH:
        raise BadToolName("MCP 规范工具名超过允许长度")
    return name


def split_name(name: str) -> tuple[str, str] | None:
    """拆分规范名为服务名与工具名。Args: name。"""
    parts = name.split(_DOT)
    if len(parts) != _SEGMENTS or parts[0] != PREFIX:
        return None
    return parts[1], parts[2]


@dataclass(frozen=True)
class McpTools:
    """外部 MCP 工具提供方。"""

    catalog: McpCatalog
    write_allowed: frozenset[str] = frozenset()  # 允许下发的写操作规范名
    write_policies: Mapping[str, McpWritePolicy] = field(
        default_factory=dict[str, McpWritePolicy]
    )
    codes: frozenset[str] | None = None

    @property
    def name(self) -> str:
        """返回注册表中的来源名。"""
        return PROVIDER

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回当前允许下发的工具规格。"""
        return tuple(
            spec
            for spec in (self._spec_of(one) for one in self.catalog.tools())
            if spec is not None
        )

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """校验权限并执行外部工具。Args: name, arguments。"""
        split = split_name(name)
        if split is None:
            raise UnknownTool(f"不是 MCP 工具名：{name}")
        server, tool = split
        info = self.catalog.find(server, tool)
        if info is None or self._spec_of(info) is None:
            raise UnknownTool(f"这一轮没有这个 MCP 工具：{name}")
        if self._is_write(info, name):
            raise UnknownTool("MCP 写操作必须通过本次调用的业务授权与明确确认")
        return await self.catalog.call(server, tool, arguments)

    def _is_write(self, info: McpToolInfo, name: str) -> bool:
        """判断工具是否按写操作处理。Args: info, name。"""
        return (
            not info.is_read_only
            or name in self.write_allowed
            or name in self.write_policies
        )

    def _spec_of(self, info: McpToolInfo) -> ToolSpec | None:
        """将目录项转换为允许下发的工具规格。Args: info。"""
        try:
            name = canonical_name(info.server, info.tool)
        except BadToolName:
            return None
        is_write = self._is_write(info, name)
        if is_write and (
            name not in self.write_allowed
            or not authorize(self.write_policies.get(name), self.codes)
        ):
            return None
        return ToolSpec(
            name=name,
            description=info.description,
            parameters=_object_schema(info.input_schema),
            runs_on="client" if is_write else "server",
            is_exclusive=is_write,
        )


def _object_schema(given: dict[str, Any]) -> dict[str, Any]:
    """规范化工具入参模式为对象定义。Args: given。"""
    if given.get("type") != "object":
        return {"type": "object", "properties": {}, "required": []}
    return given
