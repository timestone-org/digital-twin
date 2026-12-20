"""定义大屏数据绑定相关的入参与出参模型。"""

import uuid
from typing import Any, ClassVar

from pydantic import Field

from platform_server.apps.dashboard.schemas.common import (
    FieldKey,
    InputModel,
    NodeKey,
    OutputModel,
    UpdateModel,
    Utc,
)
from platform_server.apps.dashboard.source_kinds import SourceKind


class BindingOut(OutputModel):
    """表示单条数据绑定详情。"""

    id: uuid.UUID
    node_id: uuid.UUID
    field_key: str
    source_kind: SourceKind
    node_key: str | None
    static_value_json: Any = None
    compute_json: dict[str, Any] | None
    detail_json: dict[str, Any] | None
    transform_json: dict[str, Any] | None
    created_at: Utc
    updated_at: Utc


class BindingCreateIn(InputModel):
    """定义新增数据绑定的请求参数。"""

    id: uuid.UUID | None = None
    field_key: FieldKey
    source_kind: SourceKind
    node_key: NodeKey | None = None
    static_value_json: Any = None
    compute_json: dict[str, Any] | None = None
    detail_json: dict[str, Any] | None = None
    transform_json: dict[str, Any] | None = None


class BindingUpdateIn(UpdateModel):
    """定义修改数据绑定的请求参数。"""

    # 禁止显式置空的字段
    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset({"source_kind"})

    source_kind: SourceKind | None = None
    node_key: NodeKey | None = None
    static_value_json: Any = None
    compute_json: dict[str, Any] | None = None
    detail_json: dict[str, Any] | None = None
    transform_json: dict[str, Any] | None = None


class BindingListParams(InputModel):
    """定义绑定列表的过滤条件。"""

    node_id: uuid.UUID = Field(description="按画布节点过滤，必填")
