"""提供客户端工具执行回执的记录接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.deps import REQUIRE_USE
from ai_assistant.apps.chat.schemas.receipts import ReceiptsIn, ReceiptsOut
from ai_assistant.apps.chat.services import client_receipts
from ai_assistant.apps.chat.services.client_result import ClientToolResult
from ai_assistant.apps.chat.services.session_service import (
    require_session_for_update,
)
from ai_assistant.deps import get_session
from ai_assistant.settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

SessionDep = Annotated[AsyncSession, Depends(get_session)]
UseDep = Annotated[CallerContext, Depends(REQUIRE_USE)]

router = APIRouter(prefix=f"{API_PREFIX}/sessions", tags=["turn"])


@router.post(
    "/{session_id}:receipts",
    response_model=ApiResponse[ReceiptsOut],
    summary="记录客户端工具回执（不推进）",
)
async def save_receipts(
    session_id: uuid.UUID,
    payload: ReceiptsIn,
    session: SessionDep,
    caller: UseDep,
) -> ApiResponse[ReceiptsOut]:
    """记录指定会话下已存在调用的客户端执行回执。

    Args: session_id, payload, session, caller。
    """
    await require_session_for_update(
        session, chat_session_id=session_id, caller=caller
    )
    accepted = await client_receipts.record(
        session,
        session_id,
        [
            ClientToolResult(
                call_id=row.call_id, output=row.output, error=row.error
            )
            for row in payload.tool_results
        ],
        is_locked=True,
    )
    return ok(ReceiptsOut(accepted_call_ids=accepted))
