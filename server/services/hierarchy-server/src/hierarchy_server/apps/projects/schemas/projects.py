"""定义层级图项目、保存及历史版本的接口模型。"""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, Field, PlainSerializer, WithJsonSchema

from hierarchy_server.apps.projects.schemas.graph import HierarchyDocument
from lib.utils.timeutils import format_rfc3339

MAX_REVISION: int = 2147483647  # 最大版本号上限
HISTORY_LIMIT: int = 50  # 单项目保留历史版本数
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]


class HierarchyCreate(BaseModel):
    """表示创建层级图项目的请求模型。"""

    document: HierarchyDocument


class HierarchySave(HierarchyCreate):
    """表示保存层级图项目的请求模型。"""

    revision: int = Field(ge=1, le=MAX_REVISION - 1, strict=True)


class HierarchyRestore(BaseModel):
    """表示恢复历史版本的请求模型。"""

    revision: int = Field(ge=1, le=MAX_REVISION - 1, strict=True)
    target_revision: int = Field(ge=1, le=MAX_REVISION, strict=True)


class HierarchySummary(BaseModel):
    """表示层级图项目列表摘要模型。"""

    id: UUID
    title: str
    revision: int
    node_count: int
    updated_at: Utc


class HierarchyProject(HierarchySummary):
    """表示含完整文档的层级图项目详情模型。"""

    document: HierarchyDocument


class HierarchyPage(BaseModel):
    """表示层级图项目分页结果模型。"""

    items: list[HierarchySummary]
    page: int
    size: int
    total: int


class HierarchyVersion(BaseModel):
    """表示项目历史版本摘要模型。"""

    revision: int
    created_at: Utc


class HierarchyHistory(BaseModel):
    """表示项目历史版本游标分页模型。"""

    items: list[HierarchyVersion]
    next: str | None
    has_more: bool


class HierarchyCapabilities(BaseModel):
    """表示层级图编辑器能力与上限模型。"""

    is_enabled: bool
    max_nodes: int
    max_edges: int
    history_limit: int
