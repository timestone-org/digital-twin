"""模型供应商内部接口。

供其他服务获取全量模型目录与订阅账号短时令牌。
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers.deps import (
    CredentialsDep,
    get_container,
    get_session,
    require_service_key,
)
from ai_server.apps.llm_providers.schemas import LlmCredentialTokenOut
from ai_server.apps.llm_providers.services import (
    CatalogOut,
    build_catalog,
)
from ai_server.catalog_container import Container
from ai_server.catalog_settings import INTERNAL_PREFIX
from lib.web import ApiResponse, ok

router = APIRouter(
    prefix=INTERNAL_PREFIX,
    tags=["internal"],
    dependencies=[Depends(require_service_key)],
    include_in_schema=False,
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]


@router.get(
    "/llm-catalog", response_model=ApiResponse[CatalogOut], summary="模型目录"
)
async def read_catalog(
    session: SessionDep, container: ContainerDep
) -> ApiResponse[CatalogOut]:
    """获取全量模型目录与内容摘要版本号。Args: session, container。"""
    return ok(await build_catalog(session, cipher=container.llm.cipher))


@router.post(
    "/llm-credentials/{provider_id}:token",
    response_model=ApiResponse[LlmCredentialTokenOut],
    summary="领一份订阅账号的短时令牌",
)
async def lease_token(
    provider_id: uuid.UUID, credentials: CredentialsDep
) -> ApiResponse[LlmCredentialTokenOut]:
    """签发或刷新订阅账号的短时访问令牌。Args: provider_id, credentials。"""
    leased = await credentials.lease(provider_id)
    return ok(LlmCredentialTokenOut.model_validate(leased))
