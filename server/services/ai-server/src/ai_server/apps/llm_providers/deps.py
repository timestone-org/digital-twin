"""模型供应商接口所需的依赖注入项。

提供鉴权、会话、写操作上下文、加解密器与登录服务依赖。
"""

import uuid
from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.catalog import LLM_MANAGE
from ai_server.apps.llm_providers.enums import provider_kind_of
from ai_server.apps.llm_providers.errors import (
    LlmProviderNotFound,
    LlmProviderNotLoginBased,
    LlmProvidersDisabled,
)
from ai_server.apps.llm_providers.services import (
    CredentialStore,
    DeviceLogin,
)
from ai_server.catalog_container import Container
from ai_server.catalog_deps import (
    WriteGate,
    get_caller,
    get_container,
    get_idempotency_key,
    get_session,
    require,
    require_service_key,
)
from lib.auth import CallerContext
from lib.crypto import SecretCipher

__all__ = [
    "CipherDep",
    "CredentialsDep",
    "LoginDep",
    "LoginProviderDep",
    "ManageActorDep",
    "ManageCacheDep",
    "ManageDep",
    "ProbeTimeoutDep",
    "get_caller",
    "get_cipher",
    "get_container",
    "get_credentials",
    "get_device_login",
    "get_login_provider",
    "get_manage_cache_gate",
    "get_manage_gate",
    "get_session",
    "require",
    "require_service_key",
]


def get_cipher(
    container: Annotated[Container, Depends(get_container)],
) -> SecretCipher:
    """获取密钥加解密器；未启用供应商目录时拒绝请求。

    Args: container。
    """
    if container.llm.cipher is None:
        raise LlmProvidersDisabled(
            "本部署没开模型供应商目录：请先配 AI_LLM_PROVIDER_SECRET"
        )
    return container.llm.cipher


def get_probe_timeout(
    container: Annotated[Container, Depends(get_container)],
) -> float:
    """获取供应商探测请求的超时时间。

    Args: container。
    """
    return container.settings.llm_probe_timeout_s


def get_manage_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(LLM_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构造具备管理权限与幂等校验的写操作上下文。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


def get_manage_cache_gate(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(LLM_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteGate:
    """构造不绑定数据库事务的缓存幂等管理写操作上下文。

    Args: container, caller, idempotency_key。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
    )


CipherDep = Annotated[SecretCipher, Depends(get_cipher)]
ManageActorDep = Annotated[CallerContext, Depends(require(LLM_MANAGE))]
ManageCacheDep = Annotated[WriteGate, Depends(get_manage_cache_gate)]
ManageDep = Annotated[WriteGate, Depends(get_manage_gate)]
ProbeTimeoutDep = Annotated[float, Depends(get_probe_timeout)]


def get_credentials(
    container: Annotated[Container, Depends(get_container)],
) -> CredentialStore:
    """获取登录凭据读写服务；未启用供应商目录时拒绝请求。

    Args: container。
    """
    if container.llm.credentials is None:
        raise LlmProvidersDisabled(
            "本部署没开模型供应商目录：请先配 AI_LLM_PROVIDER_SECRET"
        )
    return container.llm.credentials


def get_device_login(
    container: Annotated[Container, Depends(get_container)],
) -> DeviceLogin:
    """获取设备码登录服务；未启用供应商目录时拒绝请求。

    Args: container。
    """
    if container.llm.device_login is None:
        raise LlmProvidersDisabled(
            "本部署没开模型供应商目录：请先配 AI_LLM_PROVIDER_SECRET"
        )
    return container.llm.device_login


async def get_login_provider(
    provider_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> uuid.UUID:
    """校验指定供应商存在且采用登录方式后返回其标识。

    Args: provider_id, session。
    """
    row = await crud.provider.get(session, provider_id)
    if row is None:
        raise LlmProviderNotFound("没有这一路供应商")
    spec = provider_kind_of(row.kind)
    if spec is None or not spec.is_login_required:
        raise LlmProviderNotLoginBased("这一路不走登录，它填的是端点与密钥")
    await session.rollback()
    return provider_id


CredentialsDep = Annotated[CredentialStore, Depends(get_credentials)]
LoginDep = Annotated[DeviceLogin, Depends(get_device_login)]
LoginProviderDep = Annotated[uuid.UUID, Depends(get_login_provider)]
