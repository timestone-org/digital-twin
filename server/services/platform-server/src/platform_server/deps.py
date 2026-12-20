"""全服务共用的依赖注入入口。"""

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession

from lib.idempotency import normalize_idempotency_key
from lib.objectstore import ObjectStore
from lib.stream import StreamLike
from lib.web.authdeps import (
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
    build_auth_deps,
)
from lib.web.write_gate import WriteGate
from platform_server.container import Container

__all__ = [
    "REQUIRED_CODES_ATTR",
    "REQUIRED_MODE_ATTR",
    "WriteGate",
    "get_caller",
    "get_container",
    "get_idempotency_key",
    "get_object_store",
    "get_session",
    "get_stream",
    "require",
    "require_service_key",
]


def get_container(request: Request) -> Container:
    """获取当前应用的依赖容器。Args: request。"""
    container = request.app.state.container
    if not isinstance(container, Container):  # pragma: no cover  # 不可达分支
        raise RuntimeError("应用未装配 container")
    return container


async def _request_transaction(
    container: Annotated[Container, Depends(get_container)],
) -> AsyncIterator[AsyncSession]:
    """为单次请求提供数据库事务会话。Args: container。"""
    async with container.database.session() as session:
        yield session


async def get_session(
    session: Annotated[
        AsyncSession, Depends(_request_transaction, scope="function")
    ],
) -> AsyncSession:
    """返回当前请求绑定的数据库会话。Args: session。"""
    return session


def get_object_store(
    container: Annotated[Container, Depends(get_container)],
) -> ObjectStore:
    """获取对象存储客户端。Args: container。"""
    return container.object_store


def get_stream(
    container: Annotated[Container, Depends(get_container)],
) -> StreamLike:
    """获取作业流客户端。Args: container。"""
    return container.stream


def get_idempotency_key(
    idempotency_key: Annotated[str | None, Header()] = None,
) -> str | None:
    """读取并校验请求幂等键。Args: idempotency_key。"""
    return normalize_idempotency_key(idempotency_key)


def _signing_secret_of(request: Request) -> str:
    """提取边缘身份签名密钥。Args: request。"""
    settings = get_container(request).settings
    return settings.edge_signing_secret.get_secret_value()


def _service_key_of(request: Request) -> str:
    """提取内部服务间通信密钥。Args: request。"""
    return get_container(request).settings.edge_service_key.get_secret_value()


_auth = build_auth_deps(
    signing_secret_of=_signing_secret_of,
    service_key_of=_service_key_of,
)

get_caller = _auth.caller
require = _auth.require
require_service_key = _auth.service_key
