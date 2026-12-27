"""提供认证与授权相关的 FastAPI 依赖注入项。"""

import hmac
from collections.abc import AsyncIterator, Awaitable, Callable
from ipaddress import ip_address
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import user_crud
from auth_server.apps.auth.errors import (
    AccountDisabled,
    PermissionRequired,
    ServiceKeyInvalid,
    TokenInvalid,
)
from auth_server.apps.auth.services import (
    ActiveUserCredentials,
    DetachedOperation,
    Identity,
    Operation,
    is_embed_session,
    load_identity_by_id,
    looks_like_api_key,
)
from auth_server.apps.auth.services.grant_service import lock_operator_for_write
from auth_server.apps.auth.services.token_service import (
    parse_bearer,
    parse_subject_uuid,
)
from auth_server.container import Container
from lib.auth import CallerContext, decode_caller
from lib.web.authdeps import (
    MODE_ALL,
    MODE_ANY,
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
)

SERIALIZED_LOCK_ATTR = "__auth_serialized_lock__"  # 串行锁属性名

__all__ = [
    "REQUIRED_CODES_ATTR",
    "REQUIRED_MODE_ATTR",
    "SERIALIZED_LOCK_ATTR",
    "get_container",
    "get_detached_active_user",
    "get_detached_operation",
    "get_identity",
    "get_management_user_id",
    "get_operation",
    "get_session",
    "get_source_ip",
    "require",
    "require_codes",
    "require_detached",
    "require_serialized_operation",
    "require_service_key",
]


def get_container(request: Request) -> Container:
    """获取应用装配的依赖容器。

    Args: request。
    """
    container = request.app.state.container
    if not isinstance(container, Container):  # pragma: no cover  # 装配不可达
        raise RuntimeError("应用未装配 container")
    return container


async def _request_transaction(
    container: Annotated[Container, Depends(get_container)],
) -> AsyncIterator[AsyncSession]:
    """提供请求级数据库事务会话。

    Args: container。
    """
    async with container.database.session() as session:
        yield session


async def get_session(
    session: Annotated[
        AsyncSession, Depends(_request_transaction, scope="function")
    ],
) -> AsyncSession:
    """提供在响应发送前完成的请求事务会话。Args: session。"""
    return session


def _decode_management_user_id(
    container: Container, authorization: str | None
) -> UUID:
    """从管理面 Bearer 令牌解析用户标识。Args: container, authorization。"""
    token = parse_bearer(authorization)
    if token is None:
        raise TokenInvalid("未提供访问令牌")
    if looks_like_api_key(token):
        raise TokenInvalid("API 密钥不能用于账号管理面，请改用账号令牌")
    claims = container.tokens.decode_access(token)
    if is_embed_session(claims):
        raise TokenInvalid("嵌入会话不能用于账号管理面")
    return parse_subject_uuid(claims.subject)


async def get_management_user_id(
    container: Annotated[Container, Depends(get_container)],
    authorization: Annotated[str | None, Header()] = None,
) -> UUID:
    """从管理面请求头校验并解析操作者用户标识。

    Args: container, authorization。
    """
    return _decode_management_user_id(container, authorization)


async def _load_active_identity(
    session: AsyncSession, user_id: UUID
) -> Identity:
    """加载并校验处于启用状态的用户身份。Args: session, user_id。"""
    identity = await load_identity_by_id(session, user_id)
    if identity is None:
        raise TokenInvalid("令牌对应的账号不存在")
    if not identity.user.is_active:
        raise AccountDisabled("账号已停用，请联系管理员")
    return identity


def _verified_edge_caller(
    request: Request, container: Container, user_id: UUID
) -> CallerContext | None:
    """核验边缘签名身份头并确认其主体与管理面令牌一致。

    Args: request, container, user_id。
    """
    outcome = decode_caller(
        request.headers,
        signing_secret=(
            container.settings.edge_signing_secret.get_secret_value()
        ),
        now=container.verify.clock(),
    )
    if outcome.caller is None or outcome.caller.user_id != user_id:
        return None
    return outcome.caller


def _assert_permissions(
    subject: CallerContext | Identity,
    required: frozenset[str],
    mode: str,
) -> None:
    """校验调用主体是否满足声明的权限码集合。

    Args: subject, required, mode。
    """
    satisfied = (
        subject.has_any(required)
        if mode == MODE_ANY
        else subject.has_all(required)
    )
    if not satisfied:
        raise PermissionRequired("没有该操作的权限")


def _build_operation(
    request: Request, identity: Identity, container: Container
) -> Operation:
    """构建包含操作者身份与可信来源地址的写操作上下文。

    Args: request, identity, container。
    """
    edge_key = container.settings.edge_service_key.get_secret_value()
    return Operation(operator=identity, source_ip=_client_ip(request, edge_key))


async def get_identity(
    user_id: Annotated[UUID, Depends(get_management_user_id)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Identity:
    """从管理面 Bearer 令牌解析并加载调用者身份。

    Args: user_id, session。
    """
    return await _load_active_identity(session, user_id)


async def get_detached_active_user(
    container: Annotated[Container, Depends(get_container)],
    user_id: Annotated[UUID, Depends(get_management_user_id)],
) -> ActiveUserCredentials:
    """独立加载并校验处于启用状态的用户凭据，不绑定请求级数据库会话。

    Args: container, user_id。
    """
    async with container.database.session() as session:
        user = await user_crud.get(session, user_id)
        if user is None:
            raise TokenInvalid("令牌对应的账号不存在")
        if not user.is_active:
            raise AccountDisabled("账号已停用，请联系管理员")
        return ActiveUserCredentials(
            user_id=user.id, hashed_password=user.hashed_password
        )


async def get_operation(
    request: Request,
    identity: Annotated[Identity, Depends(get_identity)],
    container: Annotated[Container, Depends(get_container)],
) -> Operation:
    """构建写操作上下文，包含操作者身份与来源地址。

    Args: request, identity, container。
    """
    return _build_operation(request, identity, container)


async def get_detached_operation(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    user_id: Annotated[UUID, Depends(get_management_user_id)],
) -> DetachedOperation:
    """构建独立于请求级数据库会话的写操作上下文。

    Args: request, container, user_id。
    """
    edge_key = container.settings.edge_service_key.get_secret_value()
    return DetachedOperation(
        operator_id=user_id, source_ip=_client_ip(request, edge_key)
    )


def get_source_ip(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
) -> str | None:
    """解析请求的来源 IP 地址（ADR-0065）。

    Args: request, container。
    """
    edge_key = container.settings.edge_service_key.get_secret_value()
    return _client_ip(request, edge_key)


def require(
    *codes: str, mode: str = MODE_ALL
) -> Callable[[Identity], Awaitable[Identity]]:
    """构建要求调用者满足给定权限码的依赖项。

    Args: codes, mode（`all` 全满足 / `any` 任一满足）。
    """
    required = frozenset(codes)

    async def dependency(
        identity: Annotated[Identity, Depends(get_identity)],
    ) -> Identity:
        """校验调用者是否满足声明的权限码。Args: identity。"""
        _assert_permissions(identity, required, mode)
        return identity

    setattr(dependency, REQUIRED_CODES_ATTR, required)
    setattr(dependency, REQUIRED_MODE_ATTR, mode)
    return dependency


def require_codes(
    *codes: str, mode: str = MODE_ALL
) -> Callable[[Request, Container, UUID, AsyncSession], Awaitable[None]]:
    """构建仅校验权限码、不向路由返回用户对象的依赖项。

    Args: codes, mode（`all` 全满足 / `any` 任一满足）。
    """
    required = frozenset(codes)

    async def dependency(
        request: Request,
        container: Annotated[Container, Depends(get_container)],
        user_id: Annotated[UUID, Depends(get_management_user_id)],
        session: Annotated[AsyncSession, Depends(get_session)],
    ) -> None:
        """校验调用者是否满足声明的权限码。

        Args: request, container, user_id, session。
        """
        caller = _verified_edge_caller(request, container, user_id)
        if caller is not None:
            _assert_permissions(caller, required, mode)
            return
        identity = await _load_active_identity(session, user_id)
        _assert_permissions(identity, required, mode)

    setattr(dependency, REQUIRED_CODES_ATTR, required)
    setattr(dependency, REQUIRED_MODE_ATTR, mode)
    return dependency


def require_detached(
    *codes: str, mode: str = MODE_ALL
) -> Callable[[Request, Container, UUID], Awaitable[None]]:
    """构建不绑定请求级数据库会话的权限校验依赖项。

    Args: codes, mode。
    """
    required = frozenset(codes)

    async def dependency(
        request: Request,
        container: Annotated[Container, Depends(get_container)],
        user_id: Annotated[UUID, Depends(get_management_user_id)],
    ) -> None:
        """在不绑定请求事务的前提下校验调用者权限。

        Args: request, container, user_id。
        """
        caller = _verified_edge_caller(request, container, user_id)
        if caller is not None:
            _assert_permissions(caller, required, mode)
            return
        async with container.database.session() as session:
            identity = await _load_active_identity(session, user_id)
        _assert_permissions(identity, required, mode)

    setattr(dependency, REQUIRED_CODES_ATTR, required)
    setattr(dependency, REQUIRED_MODE_ATTR, mode)
    return dependency


def require_serialized_operation(
    code: str,
) -> Callable[[Request, Container, UUID, AsyncSession], Awaitable[Operation]]:
    """构建需串行化并复核权限的写操作依赖项。Args: code。"""

    async def dependency(
        request: Request,
        container: Annotated[Container, Depends(get_container)],
        user_id: Annotated[UUID, Depends(get_management_user_id)],
        session: Annotated[AsyncSession, Depends(get_session)],
    ) -> Operation:
        """串行锁定操作者并复核权限后返回写操作上下文。

        Args: request, container, user_id, session。
        """
        current = await lock_operator_for_write(session, user_id, code)
        return _build_operation(request, current, container)

    setattr(dependency, REQUIRED_CODES_ATTR, frozenset((code,)))
    setattr(dependency, REQUIRED_MODE_ATTR, MODE_ALL)
    setattr(dependency, SERIALIZED_LOCK_ATTR, True)
    return dependency


async def require_service_key(
    container: Annotated[Container, Depends(get_container)],
    x_service_key: Annotated[str | None, Header()] = None,
) -> None:
    """校验内部端点的服务级密钥。

    Args: container, x_service_key。
    """
    expected = container.settings.edge_service_key.get_secret_value()
    if not expected or not x_service_key:
        raise ServiceKeyInvalid("服务级密钥缺失")
    if not hmac.compare_digest(expected, x_service_key):
        raise ServiceKeyInvalid("服务级密钥不符")


def _client_ip(request: Request, edge_key: str) -> str | None:
    """解析可信来源地址，无有效边缘头时返回连接地址。

    Args: request, edge_key。
    """
    address = request.headers.get("X-Edge-Source-IP")
    supplied_key = request.headers.get("X-Edge-Audit-Key")
    if (
        address
        and supplied_key
        and hmac.compare_digest(edge_key.encode(), supplied_key.encode())
    ):
        try:
            return str(ip_address(address))
        except ValueError:
            pass
    return request.client.host if request.client else None
