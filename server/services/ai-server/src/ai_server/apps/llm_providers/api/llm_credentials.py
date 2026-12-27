"""订阅账号登录态接口。

提供登录态查询、设备码登录发起与轮询以及退出登录能力。
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status

from ai_server.apps.llm_providers.catalog import LLM_VIEW
from ai_server.apps.llm_providers.deps import (
    CredentialsDep,
    LoginDep,
    LoginProviderDep,
    ManageActorDep,
    ManageCacheDep,
    require,
)
from ai_server.apps.llm_providers.errors import LlmCredentialNotFound
from ai_server.apps.llm_providers.schemas import (
    LlmCredentialOut,
    LlmDeviceLoginPollIn,
    LlmDeviceLoginPollOut,
    LlmDeviceLoginStartOut,
)
from ai_server.apps.llm_providers.services import (
    CredentialStore,
    DeviceLogin,
)
from ai_server.catalog_settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

router = APIRouter(
    prefix=f"{API_PREFIX}/llm-providers", tags=["llm-credential"]
)

ViewDep = Annotated[CallerContext, Depends(require(LLM_VIEW))]


@router.get(
    "/{provider_id}/credential",
    response_model=ApiResponse[LlmCredentialOut],
    summary="订阅账号登录态",
)
async def read_credential(
    _viewer: ViewDep,
    provider_id: LoginProviderDep,
    credentials: CredentialsDep,
) -> ApiResponse[LlmCredentialOut]:
    """查询供应商订阅账号登录态。Args: _viewer, provider_id, credentials。"""
    found = await credentials.status(provider_id)
    return ok(LlmCredentialOut.model_validate(found))


@router.post(
    "/{provider_id}/credential:start-login",
    response_model=ApiResponse[LlmDeviceLoginStartOut],
    summary="开始设备码登录",
)
async def start_login(
    write: ManageCacheDep, provider_id: LoginProviderDep, login: LoginDep
) -> ApiResponse[LlmDeviceLoginStartOut]:
    """发起设备码登录并支持幂等键。Args: write, provider_id, login。"""
    return ok(
        await write.run_once(
            endpoint=f"start_llm_device_login:{provider_id}",
            model=LlmDeviceLoginStartOut,
            action=lambda: _started(login, provider_id),
        )
    )


@router.post(
    "/{provider_id}/credential:poll-login",
    response_model=ApiResponse[LlmDeviceLoginPollOut],
    summary="问一次登录好了没",
)
async def poll_login(
    actor: ManageActorDep,
    provider_id: LoginProviderDep,
    body: LlmDeviceLoginPollIn,
    credentials: CredentialsDep,
    login: LoginDep,
) -> ApiResponse[LlmDeviceLoginPollOut]:
    """查询登录进度。Args: actor, provider_id, body, credentials, login。"""
    return ok(
        await _polled(provider_id, body, credentials, login, str(actor.user_id))
    )


@router.delete(
    "/{provider_id}/credential",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="退出订阅账号",
)
async def forget_credential(
    _actor: ManageActorDep,
    provider_id: LoginProviderDep,
    credentials: CredentialsDep,
) -> Response:
    """退出并删除供应商登录态。Args: _actor, provider_id, credentials。"""
    if not await credentials.forget(provider_id):
        raise LlmCredentialNotFound("这一路订阅账号本来就没登录")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _started(
    login: DeviceLogin, provider_id: uuid.UUID
) -> LlmDeviceLoginStartOut:
    """发起设备码登录并转换为响应数据。Args: login, provider_id。"""
    return LlmDeviceLoginStartOut.model_validate(await login.start(provider_id))


async def _polled(
    provider_id: uuid.UUID,
    body: LlmDeviceLoginPollIn,
    credentials: CredentialStore,
    login: DeviceLogin,
    actor: str,
) -> LlmDeviceLoginPollOut:
    """轮询登录进度并在完成时补充登录态。

    Args: provider_id, body, credentials, login, actor。
    """
    progress = await login.poll(body.ref, provider_id=provider_id, actor=actor)
    if not progress.is_done:
        return LlmDeviceLoginPollOut(
            is_done=False, interval_s=progress.interval_s
        )
    found = await credentials.status(provider_id)
    return LlmDeviceLoginPollOut(
        is_done=True,
        interval_s=progress.interval_s,
        credential=LlmCredentialOut.model_validate(found),
    )
