"""知识库与来源的请求及响应模型。"""

import uuid
from datetime import datetime
from typing import Annotated, Any, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from knowledge_server.apps.knowledge.models.knowledge_base import (
    DESCRIPTION_MAX_LENGTH,
    NAME_MAX_LENGTH,
    STRATEGIES,
)
from knowledge_server.apps.knowledge.schemas.reembedding import VectorStatus


class KnowledgeBaseIn(BaseModel):
    """创建知识库的请求参数。"""

    name: str = Field(min_length=1, max_length=NAME_MAX_LENGTH)
    description: str = Field(default="", max_length=DESCRIPTION_MAX_LENGTH)
    retrieval_strategy: str = Field(default="hybrid")

    @field_validator("retrieval_strategy")
    @classmethod
    def _strategy_must_be_known(cls, given: str) -> str:
        """校验检索策略名称是否已登记。Args: given。"""
        if given not in STRATEGIES:
            raise ValueError(f"没有叫 {given} 的检索策略")
        return given


class KnowledgeBaseMetadataIn(BaseModel):
    """更新知识库名称或描述的请求参数。"""

    model_config = ConfigDict(
        extra="forbid", json_schema_extra={"minProperties": 1}
    )
    name: (
        Annotated[
            str,
            StringConstraints(
                strip_whitespace=True, min_length=1, max_length=NAME_MAX_LENGTH
            ),
        ]
        | SkipJsonSchema[None]
    ) = Field(default_factory=lambda: None)
    description: (
        Annotated[str, StringConstraints(max_length=DESCRIPTION_MAX_LENGTH)]
        | SkipJsonSchema[None]
    ) = Field(default_factory=lambda: None)

    @model_validator(mode="after")
    def _submitted_metadata(self) -> Self:
        """校验至少提交一项有效的库名或描述。"""
        if not self.model_fields_set:
            raise ValueError("请提供库名或描述")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("库名不能为空")
        if "description" in self.model_fields_set and self.description is None:
            raise ValueError("清空描述请提交空字符串")
        return self


class KnowledgeBaseOut(BaseModel):
    """知识库详情响应模型。"""

    id: uuid.UUID
    name: str
    description: str
    retrieval_strategy: str
    embedding_model: str | None
    dimensions: int | None
    vector_status: VectorStatus = "unindexed"
    owner_id: str
    document_count: int
    created_at: datetime
    updated_at: datetime


class SourceIn(BaseModel):
    """新增知识来源的请求参数。"""

    kind: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=NAME_MAX_LENGTH)
    config: dict[str, Any] = Field(default_factory=dict)


class SourceOut(BaseModel):
    """知识来源详情响应模型。"""

    id: uuid.UUID
    base_id: uuid.UUID
    kind: str
    is_identity_editable: bool = Field(alias="can_change_identity")
    name: str
    config: dict[str, Any]
    last_synced_at: datetime | None
    last_error: str  # 最近一次同步失败原因
    created_at: datetime


class SyncOut(BaseModel):
    """知识来源同步结果响应模型。"""

    registered: int
    skipped: int  # 因内容重复跳过的条数
    has_more: bool  # 是否仍有未拉取的记录
