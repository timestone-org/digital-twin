"""汇总会话域对外 HTTP 路由集合。"""

from ai_assistant.apps.chat.api import (
    advance,
    attachments,
    capabilities,
    mcp_writes,
    receipts,
    sessions,
)

ROUTERS = (  # 对外注册的路由集合
    capabilities.router,
    sessions.router,
    advance.router,
    receipts.router,
    mcp_writes.router,
    attachments.router,
)

__all__ = ["ROUTERS"]
