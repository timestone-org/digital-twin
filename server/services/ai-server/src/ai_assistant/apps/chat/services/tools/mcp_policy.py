"""提供 MCP 写工具授权政策解析与权限校验能力。"""

from dataclasses import dataclass
from functools import lru_cache
from types import MappingProxyType

from ai_assistant.mcp_settings import ResourceKind, parse_write_policies
from ai_assistant.settings import Settings

CONFIRMATION_CAPABILITY = "mcp.confirm_write"  # 写确认能力标识


@dataclass(frozen=True)
class McpWritePolicy:
    """已校验的 MCP 写操作授权政策。"""

    required_codes: frozenset[str]
    target_parameter: str
    impact: str
    resource_kind: ResourceKind = "dashboard"


@lru_cache(maxsize=16)
def _cached_policies(raw: str) -> MappingProxyType[str, McpWritePolicy]:
    """解析并缓存只读的 MCP 写策略映射，无效配置返回空集。

    Args: raw。
    """
    try:
        given = parse_write_policies(raw)
    except ValueError:
        return MappingProxyType({})
    return MappingProxyType(
        {
            name: McpWritePolicy(
                required_codes=policy.required_codes,
                target_parameter=policy.target_parameter,
                impact=policy.impact,
                resource_kind=policy.resource_kind,
            )
            for name, policy in given.items()
        }
    )


def policies_of(settings: Settings) -> dict[str, McpWritePolicy]:
    """解析部署配置中的全部 MCP 写政策。Args: settings。"""
    return dict(_cached_policies(settings.mcp_write_policies))


def policy_of(settings: Settings, name: str) -> McpWritePolicy | None:
    """查询指定工具在白名单与政策表中的写政策。Args: settings, name。"""
    if name not in settings.mcp_write_names():
        return None
    return _cached_policies(settings.mcp_write_policies).get(name)


def authorize(
    policy: McpWritePolicy | None, codes: frozenset[str] | None
) -> bool:
    """校验调用者权限集合是否满足写政策要求。Args: policy, codes。"""
    return (
        policy is not None
        and codes is not None
        and policy.required_codes <= codes
    )
