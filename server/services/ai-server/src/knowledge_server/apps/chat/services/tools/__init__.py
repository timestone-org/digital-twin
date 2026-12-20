"""导出知识库对话工具注册表的构建入口与依赖声明。"""

from knowledge_server.apps.chat.services.tools.registry import (
    ToolDeps,
    build_registry,
)

__all__ = ["ToolDeps", "build_registry"]
