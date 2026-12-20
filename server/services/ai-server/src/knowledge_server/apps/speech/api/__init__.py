"""语音输入路由集合。"""

from knowledge_server.apps.speech.api import ws

SPEECH_ROUTERS = (ws.router,)  # 语音输入路由列表

__all__ = ["SPEECH_ROUTERS"]
