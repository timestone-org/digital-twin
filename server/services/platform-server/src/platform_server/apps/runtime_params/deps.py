"""运行参数模块的 FastAPI 依赖注入定义。"""

from typing import Annotated

from fastapi import Depends

from platform_server.container import Container
from platform_server.deps import (
    get_caller,
    get_container,
    get_session,
    require,
)
from platform_server.settings import Settings

__all__ = [
    "get_caller",
    "get_container",
    "get_session",
    "get_settings",
    "require",
]


def get_settings(
    container: Annotated[Container, Depends(get_container)],
) -> Settings:
    """获取当前进程的配置对象。Args: container。"""
    return container.settings
