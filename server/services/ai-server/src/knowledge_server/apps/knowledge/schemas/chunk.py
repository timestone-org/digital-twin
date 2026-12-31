"""知识原块有界正文窗口的请求与响应模型。"""

import uuid

from pydantic import BaseModel, Field

from knowledge_server.apps.knowledge.schemas.search import LocatorOut


class ChunkWindowIn(BaseModel):
    """知识原块正文窗口的查询参数。"""

    offset: int = Field(default=0, ge=0, le=2**31 - 2)
    limit: int = Field(default=4000, ge=1, le=8000)


class ChunkWindowOut(BaseModel):
    """知识原块正文窗口的响应模型。"""

    base_id: uuid.UUID
    chunk_id: uuid.UUID
    document_title: str
    heading_path: str
    locator: LocatorOut
    text: str
    offset: int
    total_chars: int
    has_more: bool
    next_offset: int | None
