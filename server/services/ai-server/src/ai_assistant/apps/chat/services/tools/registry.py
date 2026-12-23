"""助手工具注册表装配入口，按请求组合各路工具来源。"""

from collections.abc import Mapping
from dataclasses import dataclass, field

from ai_assistant.apps.chat.services.memory.longterm import (
    PgLongTermStore,
    SessionFactory,
)
from ai_assistant.apps.chat.services.memory.milvus_longterm import (
    MilvusLongTermStore,
)
from ai_assistant.apps.chat.services.memory.ports import LongTermStore
from ai_assistant.apps.chat.services.tools.mcp_policy import McpWritePolicy
from ai_assistant.apps.chat.services.tools.providers.client import ClientTools
from ai_assistant.apps.chat.services.tools.providers.knowledge import (
    KnowledgeTools,
)
from ai_assistant.apps.chat.services.tools.providers.mcp import McpTools
from ai_assistant.apps.chat.services.tools.providers.memory import MemoryTools
from ai_assistant.apps.chat.services.tools.providers.server import ServerTools
from ai_assistant.apps.chat.skills import SkillCatalog
from ai_assistant.llm import EmbeddingAdapter
from ai_assistant.upstream import KnowledgeClient, McpCatalog, PlatformClient
from lib.db import AsyncMilvusClient
from llmcore.tools.ports import ToolProvider
from llmcore.tools.registry import ToolRegistry, registry_of
from llmcore.tools.shapes import ToolSpec


@dataclass(frozen=True)
class ProviderDeps:
    """构建工具注册表所需的依赖集合。"""

    platform: PlatformClient | None = None
    headers: dict[str, str] | None = None
    mcp: McpCatalog | None = None
    write_allowed: frozenset[str] = frozenset()
    write_policies: Mapping[str, McpWritePolicy] = field(
        default_factory=dict[str, McpWritePolicy]
    )
    codes: frozenset[str] | None = None
    sessions: SessionFactory | None = None
    embedder: EmbeddingAdapter | None = None
    knowledge: KnowledgeClient | None = None
    skills: SkillCatalog | None = None
    vector_client: AsyncMilvusClient | None = None


def _memory_store(deps: ProviderDeps) -> LongTermStore | None:
    """按是否配置独立 Milvus 客户端选择长期记忆存储实现。Args: deps。"""
    if deps.sessions is None:
        return None
    if deps.vector_client is not None:
        return MilvusLongTermStore(
            sessions=deps.sessions,
            client=deps.vector_client,
            embedder=deps.embedder,
        )
    return PgLongTermStore(sessions=deps.sessions, embedder=deps.embedder)


def build_registry(deps: ProviderDeps | None = None) -> ToolRegistry:
    """按固定顺序装配助手工具注册表。Args: deps。"""
    given = deps if deps is not None else ProviderDeps()
    headers = dict(given.headers or {})
    providers: list[ToolProvider] = [
        ServerTools(
            platform=given.platform, headers=headers, skills=given.skills
        ),
        MemoryTools(
            store=_memory_store(given),
            headers=headers,
        ),
        KnowledgeTools(client=given.knowledge, headers=headers),
        ClientTools(),
    ]
    providers.extend(_mcp_providers(given))
    return registry_of(tuple(providers))


def _mcp_providers(deps: ProviderDeps) -> tuple[McpTools, ...]:
    """按需创建外部 MCP 工具提供方。Args: deps。"""
    if deps.mcp is None or not deps.mcp.servers:
        return ()
    return (
        McpTools(
            catalog=deps.mcp,
            write_allowed=deps.write_allowed,
            write_policies=deps.write_policies,
            codes=deps.codes,
        ),
    )


def all_specs() -> tuple[ToolSpec, ...]:
    """返回全部工具的静态规格列表。"""
    return build_registry().specs
