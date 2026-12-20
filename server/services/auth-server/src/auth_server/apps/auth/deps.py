"""提供认证与授权相关的 FastAPI 依赖注入项。"""

import hmac
from collections.abc import AsyncIterator, Awaitable, Callable
from ipaddress import ip_address
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.errors import (
    AccountDisabled,
    PermissionRequired,
    ServiceKeyInvalid,
    TokenInvalid,
)
from auth_server.apps.auth.services import (
    Identity,
    Operation,
    is_embed_session,
    load_identity_by_id,
    looks_like_api_key,
)
from auth_server.apps.auth.services.grant_service import lock_operator_for_write
from auth_server.apps.auth.services.token_service import parse_bearer
from auth_server.container import Container

REQUIRED_CODES_ATTR = "__auth_required_codes__"  # 权限码属性名
REQUIRED_MODE_ATTR = "__auth_required_mode__"  # 匹配模式属性名
SERIALIZED_LOCK_ATTR = "__auth_serialized_lock__"  # 串行锁属性名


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
    return _as_uuid(claims.subject)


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


async def get_identity(
    session: Annotated[AsyncSession, Depends(get_session)],
    container: Annotated[Container, Depends(get_container)],
    authorization: Annotated[str | None, Header()] = None,
) -> Identity:
    """从管理面 Bearer 令牌解析并加载调用者身份。

    Args: session, container, authorization。
    """
    user_id = _decode_management_user_id(container, authorization)
    return await _load_active_identity(session, user_id)


async def get_detached_identity(
    container: Annotated[Container, Depends(get_container)],
    authorization: Annotated[str | None, Header()] = None,
) -> Identity:
    """独立解析并加载调用者身份，不绑定请求级数据库会话。

    Args: container, authorization。
    """
    user_id = _decode_management_user_id(container, authorization)
    async with container.database.session() as session:
        return await _load_active_identity(session, user_id)


async def get_operation(
    request: Request,
    identity: Annotated[Identity, Depends(get_identity)],
    container: Annotated[Container, Depends(get_container)],
) -> Operation:
    """构建写操作上下文，包含操作者身份与来源地址。

    Args: request, identity, container。
    """
    edge_key = container.settings.edge_service_key.get_secret_value()
    return Operation(operator=identity, source_ip=_client_ip(request, edge_key))


async def get_detached_operation(
    request: Request,
    identity: Annotated[Identity, Depends(get_detached_identity)],
    container: Annotated[Container, Depends(get_container)],
) -> Operation:
    """构建独立于请求级数据库会话的写操作上下文。

    Args: request, identity, container。
    """
    edge_key = container.settings.edge_service_key.get_secret_value()
    return Operation(operator=identity, source_ip=_client_ip(request, edge_key))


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
    *codes: str, mode: str = "all"
) -> Callable[[Identity], Awaitable[Identity]]:
    """构建要求调用者满足给定权限码的依赖项。

    Args: codes, mode（`all` 全满足 / `any` 任一满足）。
    """
    return _build_require(get_identity, *codes, mode=mode)


def require_detached(
    *codes: str, mode: str = "all"
) -> Callable[[Identity], Awaitable[Identity]]:
    """构建不绑定请求级数据库会话的权限校验依赖项。

    Args: codes, mode。
    """
    return _build_require(get_detached_identity, *codes, mode=mode)


def _build_require(
    identity_dep: Callable[..., Awaitable[Identity]],
    *codes: str,
    mode: str = "all",
) -> Callable[[Identity], Awaitable[Identity]]:
    """构造绑定指定身份依赖的权限校验依赖项。

    Args: identity_dep, codes, mode。
    """
    required = frozenset(codes)

    async def dependency(
        identity: Annotated[Identity, Depends(identity_dep)],
    ) -> Identity:
        """校验调用者是否满足声明的权限码。Args: identity。"""
        satisfied = (
            identity.has_any(required)
            if mode == "any"
            else identity.has_all(required)
        )
        if not satisfied:
            raise PermissionRequired("没有该操作的权限")
        return identity

    setattr(dependency, REQUIRED_CODES_ATTR, required)
    setattr(dependency, REQUIRED_MODE_ATTR, mode)
    return dependency


def require_serialized_operation(
    code: str,
) -> Callable[
    [Request, Identity, AsyncSession, Container], Awaitable[Operation]
]:
    """构建需串行化并复核权限的写操作依赖项。Args: code。"""
    check = require(code)

    async def dependency(
        request: Request,
        identity: Annotated[Identity, Depends(check)],
        session: Annotated[AsyncSession, Depends(get_session)],
        container: Annotated[Container, Depends(get_container)],
    ) -> Operation:
        """串行锁定操作者并复核权限后返回写操作上下文。

        Args: request, identity, session, container。
        """
        current = await lock_operator_for_write(session, identity.user.id, code)
        return await get_operation(request, current, container)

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


def _as_uuid(raw: str) -> UUID:
    """将字符串解析为 UUID，非法值抛出令牌无效错误。Args: raw。"""
    try:
        return UUID(raw)
    except ValueError as error:
        raise TokenInvalid("令牌主体不是合法标识") from error
