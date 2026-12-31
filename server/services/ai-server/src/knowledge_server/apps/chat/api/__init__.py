"""汇总知识库对话接口路由。"""

from knowledge_server.apps.chat.api import advance, sessions

CHAT_ROUTERS = (sessions.router, advance.router)  # 对话面路由集合

__all__ = ["CHAT_ROUTERS"]
