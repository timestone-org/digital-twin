"""模型用途分配接口。

提供各业务用途当前绑定的模型查询、分配与清除能力。
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers.catalog import LLM_VIEW
from ai_server.apps.llm_providers.deps import (
    ManageDep,
    get_session,
    require,
)
from ai_server.apps.llm_providers.schemas import (
    LlmAssignmentIn,
    LlmPurposeOut,
)
from ai_server.apps.llm_providers.services import assignment_service
from ai_server.catalog_settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

router = APIRouter(prefix=f"{API_PREFIX}/llm-purposes", tags=["llm-purpose"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(LLM_VIEW))]


@router.get(
    "", response_model=ApiResponse[list[LlmPurposeOut]], summary="用途清单"
)
async def list_all(
    session: SessionDep, _viewer: ViewDep
) -> ApiResponse[list[LlmPurposeOut]]:
    """列出全部业务用途及其模型分配。Args: session, _viewer。"""
    return ok(await assignment_service.list_purposes(session))


@router.put(
    "/{purpose}",
    response_model=ApiResponse[LlmPurposeOut],
    summary="给一个用途指定模型",
)
async def assign(
    purpose: str,
    body: LlmAssignmentIn,
    session: SessionDep,
    write: ManageDep,
) -> ApiResponse[LlmPurposeOut]:
    """为业务用途分配供应商与模型。Args: purpose, body, session, write。"""
    made = await assignment_service.assign(
        session, purpose, body, actor=str(write.caller.user_id)
    )
    return ok(made, message="用途已更新")


@router.delete(
    "/{purpose}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="清掉一个用途的分配",
)
async def clear(
    purpose: str, session: SessionDep, write: ManageDep
) -> Response:
    """清除指定业务用途的模型分配。Args: purpose, session, write。"""
    await assignment_service.clear(
        session, purpose, actor=str(write.caller.user_id)
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
