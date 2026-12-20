"""导出对话领域的数据访问对象，不负责提交事务。"""

from knowledge_server.apps.chat.crud.session import session_crud

__all__ = ["session_crud"]
