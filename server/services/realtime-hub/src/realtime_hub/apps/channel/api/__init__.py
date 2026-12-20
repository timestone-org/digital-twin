"""通道域路由注册表。"""

from realtime_hub.apps.channel.api import internal, ws

ROUTERS = (ws.router, internal.router)  # 通道域注册路由列表

__all__ = ["ROUTERS"]
