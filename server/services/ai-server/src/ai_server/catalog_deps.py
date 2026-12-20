"""模型管理接口的事务、签名权限、内部鉴权和幂等。"""

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.catalog_container import Container
from lib.idempotency import normalize_idempotency_key
from lib.web.authdeps import (
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
    build_auth_deps,
)
from lib.web.write_gate import WriteGate

__all__ = [
    "REQUIRED_CODES_ATTR",
    "REQUIRED_MODE_ATTR",
    "WriteGate",
    "get_caller",
    "get_container",
    "get_idempotency_key",
    "get_session",
    "require",
    "require_service_key",
]


def get_container(request: Request) -> Container:
    """获取应用组合根容器。

    Args: request。
    """
    container = request.app.state.catalog_container
    if not isinstance(container, Container):
        raise RuntimeError("应用未装配 container")
    return container


async def _request_transaction(
    container: Annotated[Container, Depends(get_container)],
) -> AsyncIterator[AsyncSession]:
    """提供单请求生命周期的数据库事务会话。

    Args: container。
    """
    async with container.database.session() as session:
        yield session


async def get_session(
    session: Annotated[
        AsyncSession, Depends(_request_transaction, scope="function")
    ],
) -> AsyncSession:
    """在响应发送前完成请求事务。Args: session。"""
    return session


def get_idempotency_key(
    idempotency_key: Annotated[str | None, Header()] = None,
) -> str | None:
    """提取并校验请求幂等键。

    Args: idempotency_key。
    """
    return normalize_idempotency_key(idempotency_key)


def _signing_secret_of(request: Request) -> str:
    """获取边缘签名校验密钥。Args: request。"""
    return get_container(request).edge_signing_secret.get_secret_value()


def _service_key_of(request: Request) -> str:
    """获取内部服务调用密钥。Args: request。"""
    return get_container(request).edge_service_key.get_secret_value()


_auth = build_auth_deps(
    signing_secret_of=_signing_secret_of,
    service_key_of=_service_key_of,
)

get_caller = _auth.caller
require = _auth.require
require_service_key = _auth.service_key
