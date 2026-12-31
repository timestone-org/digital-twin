"""定义并校验 MCP 写操作的部署授权政策。"""

import re
from functools import lru_cache
from types import MappingProxyType
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

ResourceKind = Literal["dashboard", "dataset", "report"]
MAX_TOOL_NAME_LENGTH = 64  # 工具名最大长度
# 受支持的业务资源与读写权限对
PERMISSION_PAIRS: tuple[tuple[ResourceKind, frozenset[str]], ...] = (
    ("dashboard", frozenset({"dashboard:view", "dashboard:edit"})),
    ("dataset", frozenset({"dataset:view", "dataset:manage"})),
    ("report", frozenset({"report:view", "report:manage"})),
)
TOOL_NAME = re.compile(  # 规范 MCP 工具名格式
    r"^mcp\.[A-Za-z0-9][A-Za-z0-9_-]*\.[A-Za-z0-9][A-Za-z0-9_-]*$"
)


class McpWritePolicyConfig(BaseModel):
    """表示单个 MCP 工具的写操作授权、目标字段与影响说明。"""

    model_config = ConfigDict(extra="forbid", frozen=True)
    required_codes: frozenset[str]
    target_parameter: str = Field(
        min_length=1, max_length=64, pattern=r"^[A-Za-z][A-Za-z0-9_]*$"
    )
    impact: str = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def require_known_business_permissions(self) -> "McpWritePolicyConfig":
        """校验权限对受支持且影响说明非空。"""
        if not any(
            self.required_codes == codes for _, codes in PERMISSION_PAIRS
        ):
            raise ValueError("MCP 写政策必须使用已支持的业务查看与写权限对")
        if not self.impact.strip():
            raise ValueError("MCP 写政策必须说明操作影响")
        return self

    @property
    def resource_kind(self) -> ResourceKind:
        """返回权限对对应的业务资源种类。"""
        for kind, codes in PERMISSION_PAIRS:
            if self.required_codes == codes:
                return kind
        raise ValueError("没有对应资源校验器的 MCP 写政策")


_POLICY_ADAPTER: TypeAdapter[dict[str, McpWritePolicyConfig]] = TypeAdapter(
    dict[str, McpWritePolicyConfig]
)  # MCP 写策略配置编解码器


@lru_cache(maxsize=16)
def _parse_write_policies_cached(
    given: str,
) -> MappingProxyType[str, McpWritePolicyConfig]:
    """解析并缓存只读的 MCP 写操作授权政策映射。

    Args: given。
    """
    if not given.strip():
        return MappingProxyType({})
    policies = _POLICY_ADAPTER.validate_json(given)
    for name in policies:
        if (
            len(name) > MAX_TOOL_NAME_LENGTH
            or not TOOL_NAME.fullmatch(name)
            or "__" in name
        ):
            raise ValueError("MCP 写政策必须使用规范工具名 mcp.server.tool")
    return MappingProxyType(policies)


def parse_write_policies(given: str) -> dict[str, McpWritePolicyConfig]:
    """解析并校验 MCP 写操作授权政策配置。

    Args: given。
    """
    return dict(_parse_write_policies_cached(given))
