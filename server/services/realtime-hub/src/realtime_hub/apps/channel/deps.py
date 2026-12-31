"""通道域 FastAPI 依赖注入定义。"""

import hmac
from typing import Annotated

from fastapi import Depends, Header
from starlette.requests import HTTPConnection

from lib.errors import Unauthenticated
from realtime_hub.container import Container


def get_container(connection: HTTPConnection) -> Container:
    """从连接上下文中获取服务容器。

    Args: connection。
    """
    container = connection.app.state.container
    if not isinstance(container, Container):  # pragma: no cover  # 启动期保证
        raise RuntimeError("应用未装配 container")
    return container


async def require_service_key(
    container: Annotated[Container, Depends(get_container)],
    x_service_key: Annotated[str | None, Header()] = None,
) -> None:
    """校验内部端点的服务级密钥。

    Args: container, x_service_key。
    """
    expected = container.settings.edge_service_key.get_secret_value()
    if not expected or not x_service_key:
        raise Unauthenticated("服务级密钥缺失")
    if not hmac.compare_digest(expected, x_service_key):
        raise Unauthenticated("服务级密钥不符")
