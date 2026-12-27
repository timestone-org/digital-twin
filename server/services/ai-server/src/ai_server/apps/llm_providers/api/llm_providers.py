"""模型供应商管理接口。

提供供应商配置的增删改查以及端点连通性探测能力。
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers.catalog import LLM_VIEW
from ai_server.apps.llm_providers.deps import (
    CipherDep,
    ManageActorDep,
    ManageDep,
    ProbeTimeoutDep,
    get_session,
    require,
)
from ai_server.apps.llm_providers.schemas import (
    LlmProbeIn,
    LlmProbeOut,
    LlmProviderIn,
    LlmProviderOut,
    LlmProviderUpdateIn,
)
from ai_server.apps.llm_providers.services import (
    probe_endpoint,
    provider_service,
)
from ai_server.catalog_settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params

router = APIRouter(prefix=f"{API_PREFIX}/llm-providers", tags=["llm-provider"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
PageDep = Annotated[PageParams, Depends(page_params)]
ViewDep = Annotated[CallerContext, Depends(require(LLM_VIEW))]


@router.get(
    "", response_model=ApiResponse[Page[LlmProviderOut]], summary="供应商列表"
)
async def list_all(
    session: SessionDep, _viewer: ViewDep, page: PageDep
) -> ApiResponse[Page[LlmProviderOut]]:
    """分页列出模型供应商。Args: session, _viewer, page。"""
    items, total = await provider_service.list_providers(
        session, offset=page.offset, limit=page.size
    )
    return ok(
        Page[LlmProviderOut](
            items=items, page=page.page, size=page.size, total=total
        )
    )


@router.post(
    "",
    response_model=ApiResponse[LlmProviderOut],
    status_code=status.HTTP_201_CREATED,
    summary="新建供应商",
)
async def create(
    body: LlmProviderIn,
    session: SessionDep,
    write: ManageDep,
    cipher: CipherDep,
    response: Response,
) -> ApiResponse[LlmProviderOut]:
    """创建模型供应商并支持幂等键。

    Args: body, session, write, cipher, response。
    """
    created = await write.run_once(
        endpoint="create_llm_provider",
        model=LlmProviderOut,
        action=lambda: provider_service.create_provider(
            session, body, cipher=cipher, actor=str(write.caller.user_id)
        ),
    )
    response.headers["Location"] = f"{API_PREFIX}/llm-providers/{created.id}"
    return ok(created, message="供应商已创建")


@router.get(
    "/{provider_id}",
    response_model=ApiResponse[LlmProviderOut],
    summary="供应商详情",
)
async def get_one(
    session: SessionDep, _viewer: ViewDep, provider_id: uuid.UUID
) -> ApiResponse[LlmProviderOut]:
    """获取指定模型供应商详情。Args: session, _viewer, provider_id。"""
    return ok(await provider_service.read_provider(session, provider_id))


@router.patch(
    "/{provider_id}",
    response_model=ApiResponse[LlmProviderOut],
    summary="更新供应商",
)
async def update(
    provider_id: uuid.UUID,
    body: LlmProviderUpdateIn,
    session: SessionDep,
    actor: ManageActorDep,
    cipher: CipherDep,
) -> ApiResponse[LlmProviderOut]:
    """更新模型供应商配置。Args: provider_id, body, session, actor, cipher。"""
    updated = await provider_service.update_provider(
        session,
        provider_id,
        body,
        cipher=cipher,
        actor=str(actor.user_id),
    )
    return ok(updated, message="供应商已更新")


@router.delete(
    "/{provider_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除供应商",
)
async def remove(
    provider_id: uuid.UUID, session: SessionDep, actor: ManageActorDep
) -> Response:
    """删除指定模型供应商。Args: provider_id, session, actor。"""
    await provider_service.delete_provider(
        session, provider_id, actor=str(actor.user_id)
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    ":probe",
    response_model=ApiResponse[LlmProbeOut],
    summary="保存前探一次端点",
)
async def probe_draft(
    body: LlmProbeIn, _actor: ManageActorDep, timeout_s: ProbeTimeoutDep
) -> ApiResponse[LlmProbeOut]:
    """探测未保存的供应商端点连通性。Args: body, _actor, timeout_s。"""
    made = await probe_endpoint(
        kind=body.kind,
        base_url=body.base_url,
        api_key=(
            body.api_key.get_secret_value() if body.api_key is not None else ""
        ),
        timeout_s=timeout_s,
        is_url_validated=True,
    )
    return ok(LlmProbeOut(**made.__dict__))


@router.post(
    "/{provider_id}:probe",
    response_model=ApiResponse[LlmProbeOut],
    summary="按已存的密钥探一次端点",
)
async def probe_stored(
    provider_id: uuid.UUID,
    session: SessionDep,
    _actor: ManageActorDep,
    cipher: CipherDep,
    timeout_s: ProbeTimeoutDep,
) -> ApiResponse[LlmProbeOut]:
    """探测已保存供应商的端点连通性。

    Args: provider_id, session, _actor, cipher, timeout_s。
    """
    kind, base_url, api_key = await provider_service.stored_api_key(
        session, provider_id, cipher=cipher
    )
    made = await probe_endpoint(
        kind=kind, base_url=base_url, api_key=api_key, timeout_s=timeout_s
    )
    return ok(LlmProbeOut(**made.__dict__))
