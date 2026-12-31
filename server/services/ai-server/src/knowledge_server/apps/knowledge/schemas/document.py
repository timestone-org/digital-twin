"""文档相关的请求与响应模型及状态校验。"""

import uuid
from datetime import datetime

from pydantic import BaseModel, Field

from knowledge_server.apps.knowledge.errors import UnknownDocumentStatus
from knowledge_server.apps.knowledge.models.document import (
    STATUSES,
    TITLE_MAX_LENGTH,
)


class UploadTicketIn(BaseModel):
    """申请直传凭证的请求参数。"""

    filename: str = Field(min_length=1, max_length=TITLE_MAX_LENGTH)
    content_type: str = Field(default="", max_length=128)
    size_bytes: int = Field(gt=0)


class UploadTicketOut(BaseModel):
    """直传表单凭证响应，调用方需按序提交字段并将文件置于末尾。"""

    document_id: uuid.UUID
    url: str
    fields: dict[str, str]
    object_key: str
    expires_seconds: int


class RegisterDocumentIn(BaseModel):
    """确认直传完成并登记文档的请求参数。"""

    document_id: uuid.UUID
    filename: str = Field(min_length=1, max_length=TITLE_MAX_LENGTH)


class DocumentOut(BaseModel):
    """文档详情响应模型。"""

    id: uuid.UUID
    base_id: uuid.UUID
    source_id: uuid.UUID
    title: str
    media_type: str
    byte_size: int
    status: str  # 文档处理状态
    failure_reason: str  # 面向用户的失败原因说明
    chunk_count: int
    has_raw: bool  # 是否存在可预览或下载的原件
    created_at: datetime
    ready_at: datetime | None


def checked_status(given: str) -> str:
    """校验文档状态取值是否有效，空串表示不筛选。Args: given。"""
    if given and given not in STATUSES:
        raise UnknownDocumentStatus(f"没有叫 {given} 的文档状态")
    return given
