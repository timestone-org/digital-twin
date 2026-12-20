"""提供 AI 助手路由所需的容器、事务会话、幂等键与鉴权依赖。"""

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.container import Container
from lib.idempotency import normalize_idempotency_key
from lib.web.authdeps import build_auth_deps


def get_container(request: Request) -> Container:
    """从请求状态中获取已装配的容器。

    Args: request。
    """
    state = request.app.state
    container = getattr(
        state, "assistant_container", getattr(state, "container", None)
    )
    if not isinstance(container, Container):  # pragma: no cover  # 装配失败
        raise RuntimeError("应用未装配 container")
    return container


async def _request_transaction(
    container: Annotated[Container, Depends(get_container)],
) -> AsyncIterator[AsyncSession]:
    """为单次请求提供受控的数据库会话事务。

    Args: container。
    """
    async with container.database.session() as session:
        yield session


async def get_session(
    session: Annotated[
        AsyncSession, Depends(_request_transaction, scope="function")
    ],
) -> AsyncSession:
    """向路由注入请求级数据库会话。Args: session。"""
    return session


def get_idempotency_key(
    idempotency_key: Annotated[str | None, Header()] = None,
) -> str | None:
    """解析并校验请求头中的幂等键。

    Args: idempotency_key。
    """
    return normalize_idempotency_key(idempotency_key)


def _signing_secret_of(request: Request) -> str:
    """读取边缘身份签名密钥。

    Args: request。
    """
    settings = get_container(request).settings
    return settings.edge_signing_secret.get_secret_value()


def _service_key_of(request: Request) -> str:
    """读取内部服务调用密钥。

    Args: request。
    """
    return get_container(request).settings.edge_service_key.get_secret_value()


_auth = build_auth_deps(
    signing_secret_of=_signing_secret_of,
    service_key_of=_service_key_of,
)

get_caller = _auth.caller
require = _auth.require
require_service_key = _auth.service_key
