"""点位混合检索的有限结果、嵌入状态与向量重建契约。"""

import uuid
from typing import Literal

from pydantic import Field

from platform_server.apps.collect.protocols import ReadableProtocol
from platform_server.apps.collect.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

PointEmbeddingIndexState = Literal[
    "ready", "rebuilding", "needs_rebuild", "unconfigured", "unavailable"
]
PointEmbeddingRebuildMode = Literal["full", "retry_failed"]


class PointMatchOut(OutputModel):
    """可绑定的点位候选，不含连接凭据或现场地址。"""

    id: uuid.UUID
    source_id: uuid.UUID
    node_key: str
    code: str
    name: str
    description: str | None
    unit: str | None
    source_name: str
    source_protocol: ReadableProtocol
    is_enabled: bool
    is_exact: bool
    score: float


class PointMatchesOut(OutputModel):
    """候选及当前语义索引的可用程度。"""

    items: list[PointMatchOut]
    mode: Literal["hybrid", "keyword"]
    pending_count: int = Field(ge=0)
    note: str | None = None


class PointEmbeddingModelOut(OutputModel):
    """点位智能搜索使用的嵌入模型非敏感展示信息。"""

    purpose: str | None = None
    provider_name: str | None = None
    model_name: str | None = None
    dimensions: int | None = None
    is_fallback: bool = False


class PointEmbeddingRebuildIn(InputModel):
    """触发点位向量重新生成或重试失败项的入参。"""

    mode: PointEmbeddingRebuildMode = "full"


class PointEmbeddingStatusOut(OutputModel):
    """点位智能搜索嵌入模型与向量索引进度。"""

    status: PointEmbeddingIndexState
    is_rebuild_required: bool
    total_points: int = Field(ge=0)
    indexed_points: int = Field(ge=0)
    pending_points: int = Field(ge=0)
    failed_points: int = Field(ge=0)
    active_indexed_points: int = Field(ge=0)
    configured: PointEmbeddingModelOut | None = None
    active: PointEmbeddingModelOut | None = None
    rebuild_epoch: int = Field(ge=0)
    rebuild_requested_at: Utc | None = None
    last_indexed_at: Utc | None = None
    note: str | None = None
