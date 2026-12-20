"""提供 MCP 写工具授权政策解析与权限校验能力。"""

from dataclasses import dataclass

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


def policies_of(settings: Settings) -> dict[str, McpWritePolicy]:
    """解析部署配置中的全部 MCP 写政策。Args: settings。"""
    try:
        given = parse_write_policies(settings.mcp_write_policies)
    except ValueError:
        return {}
    return {
        name: McpWritePolicy(
            required_codes=policy.required_codes,
            target_parameter=policy.target_parameter,
            impact=policy.impact,
            resource_kind=policy.resource_kind,
        )
        for name, policy in given.items()
    }


def policy_of(settings: Settings, name: str) -> McpWritePolicy | None:
    """查询指定工具在白名单与政策表中的写政策。Args: settings, name。"""
    if name not in settings.mcp_write_names():
        return None
    return policies_of(settings).get(name)


def authorize(
    policy: McpWritePolicy | None, codes: frozenset[str] | None
) -> bool:
    """校验调用者权限集合是否满足写政策要求。Args: policy, codes。"""
    return (
        policy is not None
        and codes is not None
        and policy.required_codes <= codes
    )
