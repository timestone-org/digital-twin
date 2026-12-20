"""提供参考附件的解析接口，返回可供模型使用的文本内容。"""

from typing import Annotated

from fastapi import APIRouter, Depends

from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.schemas.attachment import (
    AttachmentParseIn,
    AttachmentParseOut,
)
from ai_assistant.container import Container
from ai_assistant.deps import get_container, require
from ai_assistant.settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

router = APIRouter(prefix=f"{API_PREFIX}/attachments", tags=["attachment"])

UseDep = Annotated[CallerContext, Depends(require(ASSISTANT_USE))]
ContainerDep = Annotated[Container, Depends(get_container)]


@router.post(
    ":parse",
    response_model=ApiResponse[AttachmentParseOut],
    summary="把上传的文件读成给模型看的文本",
)
async def parse_attachment(
    payload: AttachmentParseIn, _caller: UseDep, container: ContainerDep
) -> ApiResponse[AttachmentParseOut]:
    """解析上传的附件并返回文本摘要与内容。

    Args: payload, _caller, container。
    """
    parsed = await container.attachments.parse(
        payload.filename, payload.content_base64
    )
    return ok(
        AttachmentParseOut(
            is_truncated=parsed.is_truncated,
            text=parsed.text,
            summary=parsed.summary,
        )
    )
