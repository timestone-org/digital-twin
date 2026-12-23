"""提供知识库路由所需的容器、会话、来源集与鉴权依赖。"""

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import HTTPConnection

from knowledge_server.apps.knowledge.crud.session_route import (
    MILVUS_CLIENT_KEY,
    VECTOR_SESSION_KEY,
    paired_session_factory,
)
from knowledge_server.apps.knowledge.services.identity import caller_headers
from knowledge_server.apps.knowledge.services.sources import (
    KnowledgeSource,
    SourceDeps,
    build_sources,
)
from knowledge_server.apps.knowledge.services.sync_service import Sessions
from knowledge_server.container import Container
from lib.db import register_paired_session
from lib.idempotency import normalize_idempotency_key
from lib.web.authdeps import build_auth_deps


def get_container(connection: HTTPConnection) -> Container:
    """从 HTTP 或 WebSocket 连接中获取已装配的容器。

    Args: connection。
    """
    state = connection.app.state
    container = getattr(
        state, "knowledge_container", getattr(state, "container", None)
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
    if container.vector_milvus_client is not None:
        async with container.database.session() as session:
            session.info[MILVUS_CLIENT_KEY] = container.vector_milvus_client
            yield session
        return
    vector = container.vector_db
    if vector is container.database:
        async with container.database.session() as session:
            yield session
        return
    async with (
        vector.session() as vector_session,
        container.database.session() as session,
    ):
        session.info[VECTOR_SESSION_KEY] = vector_session
        register_paired_session(session, vector_session)
        yield session


async def get_session(
    session: Annotated[
        AsyncSession, Depends(_request_transaction, scope="function")
    ],
) -> AsyncSession:
    """向路由注入请求级数据库会话。Args: session。"""
    return session


def get_sync_sessions(
    container: Annotated[Container, Depends(get_container)],
) -> Sessions:
    """提供来源同步使用的独立会话工厂。Args: container。"""
    return paired_session_factory(
        container.database,
        container.vector_database,
        milvus_client=container.vector_milvus_client,
    )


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


def request_sources(request: Request) -> tuple[KnowledgeSource, ...]:
    """按当前请求身份构造知识来源集合。

    Args: request。
    """
    container = get_container(request)
    return build_sources(
        SourceDeps(
            store=container.objectstore,
            platform=container.platform,
            headers=caller_headers(dict(request.headers)),
            identity=container.identity,
        )
    )
