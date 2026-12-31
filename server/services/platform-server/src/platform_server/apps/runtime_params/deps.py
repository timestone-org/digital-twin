"""运行参数模块的 FastAPI 依赖注入定义。"""

from platform_server.deps import (
    get_caller,
    get_container,
    get_session,
    get_settings,
    require,
)

__all__ = [
    "get_caller",
    "get_container",
    "get_session",
    "get_settings",
    "require",
]
