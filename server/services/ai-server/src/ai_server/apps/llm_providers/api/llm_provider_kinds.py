"""供应商形态清单接口。

提供部署支持的模型供应商形态及其配置字段说明。
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from ai_server.apps.llm_providers.catalog import LLM_VIEW
from ai_server.apps.llm_providers.deps import require
from ai_server.apps.llm_providers.schemas import LlmProviderKindOut
from ai_server.apps.llm_providers.services import kind_service
from ai_server.catalog_settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

router = APIRouter(
    prefix=f"{API_PREFIX}/llm-provider-kinds", tags=["llm-provider"]
)

ViewDep = Annotated[CallerContext, Depends(require(LLM_VIEW))]


@router.get(
    "",
    response_model=ApiResponse[list[LlmProviderKindOut]],
    summary="供应商形态清单",
)
async def list_all(_viewer: ViewDep) -> ApiResponse[list[LlmProviderKindOut]]:
    """列出支持的供应商形态。Args: _viewer。"""
    return ok(kind_service.list_kinds())
