"""装配知识库对话所需的工具注册表及其依赖项。"""

from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.services.citations import Ledger
from knowledge_server.apps.chat.services.scope import BaseScope
from knowledge_server.apps.chat.services.tools.analysis import AnalysisTools
from knowledge_server.apps.chat.services.tools.client import ClientTools
from knowledge_server.apps.chat.services.tools.knowledge import (
    KnowledgeTools,
)
from knowledge_server.apps.knowledge.services.retrieval import (
    RetrievalStrategy,
)
from llmcore.tools.registry import ToolRegistry, registry_of

Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]
Refresh = Callable[[], Awaitable[object]]


@dataclass(frozen=True)
class ToolDeps:
    """封装构建知识库对话工具注册表所需的依赖资源。"""

    sessions: Sessions  # 数据库会话工厂
    strategies: tuple[RetrievalStrategy, ...]  # 可用检索策略集合
    scope: BaseScope  # 当前会话允许访问的知识库范围
    ledger: Ledger  # 当前回合引用角标账本
    result_chars: int = 0  # 单次检索回执字符预算，0 表示采用默认值
    refresh: Refresh | None = None  # 检索前刷新模型目录的回调


def build_registry(deps: ToolDeps) -> ToolRegistry:
    """构建包含知识库工具与客户端工具的对话注册表。

    Args: deps。
    """
    return registry_of(
        (
            KnowledgeTools(
                sessions=deps.sessions,
                strategies=deps.strategies,
                scope=deps.scope,
                ledger=deps.ledger,
                result_chars=deps.result_chars,
                refresh=deps.refresh,
            ),
            AnalysisTools(),
            ClientTools(),
        )
    )
