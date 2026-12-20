"""知识库检索与问答的请求及响应模型。"""

import uuid

from pydantic import BaseModel, Field

from knowledge_server.settings import MAX_RETRIEVAL_HITS


class SearchIn(BaseModel):
    """知识库检索请求参数。"""

    query: str = Field(min_length=1, max_length=2_000)
    limit: int = Field(default=8, ge=1, le=MAX_RETRIEVAL_HITS)
    strategy: str = ""  # 指定检索策略，留空使用库默认策略


class LocatorOut(BaseModel):
    """召回片段在原件中的位置信息。"""

    page: int | None = None
    page_end: int | None = None
    sheet: str = ""
    row: int | None = None
    path: list[str] = Field(default_factory=list)
    label: str = ""  # 面向用户的位置描述文本


class HitOut(BaseModel):
    """单条召回结果及出处信息。"""

    chunk_id: uuid.UUID
    document_id: uuid.UUID
    document_title: str
    text: str
    heading_path: str
    locator: LocatorOut
    score: float
    why: str  # 召回命中原因说明


class SearchOut(BaseModel):
    """知识库检索结果响应模型。"""

    hits: list[HitOut]
    strategy: str
    rounds: int
    is_complete: bool  # 是否完成全部检索轮次
    note: str  # 面向用户的检索说明信息


class AskIn(BaseModel):
    """知识库带引用问答请求参数。"""

    question: str = Field(min_length=1, max_length=2_000)
    limit: int = Field(default=8, ge=1, le=MAX_RETRIEVAL_HITS)
    strategy: str = ""  # 指定检索策略，留空使用库默认策略


class AskOut(BaseModel):
    """知识库带引用问答结果响应模型。"""

    answer: str  # 带引用角标的回答正文
    citations: list[HitOut]  # 回答依据，顺序对应正文角标
    strategy: str
    rounds: int
    is_complete: bool
    note: str
