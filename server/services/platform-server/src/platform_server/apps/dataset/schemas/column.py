"""定义台账列管理的请求与响应数据模型。"""

import uuid
from typing import Any

from pydantic import Field

from platform_server.apps.dataset.models import (
    MAX_DECIMALS,
    MAX_FORMULA_LENGTH,
)
from platform_server.apps.dataset.protocols import (
    AggFunc,
    ColumnSource,
    ColumnType,
)
from platform_server.apps.dataset.schemas.common import (
    ColumnKey,
    InputModel,
    Label,
    NodeKey,
    OutputModel,
    Unit,
    UpdateModel,
    Utc,
)
from platform_server.apps.dataset.schemas.formula import FormulaDepsOut

MAX_REORDER_IDS = 500  # 单次重排最大列数量


class ColumnOut(OutputModel):
    """台账列详情响应模型。"""

    id: uuid.UUID
    table_id: uuid.UUID
    key: str
    name: str
    unit: str | None
    decimals: int | None
    data_type: ColumnType
    source: ColumnSource
    agg: AggFunc
    node_key: str | None
    formula: str | None
    # 公式依赖信息，非公式列为空
    formula_deps: FormulaDepsOut | None
    order_index: int
    is_required: bool
    default_value: Any
    created_at: Utc
    updated_at: Utc


class ColumnCreateIn(InputModel):
    """新增台账列请求模型，未指定排序时追加至末尾。"""

    key: ColumnKey
    name: Label
    unit: Unit | None = None
    decimals: int | None = Field(default=None, ge=0, le=MAX_DECIMALS)
    data_type: ColumnType = "number"
    source: ColumnSource = "manual"
    agg: AggFunc = "avg"
    node_key: NodeKey | None = None
    formula: str | None = Field(default=None, max_length=MAX_FORMULA_LENGTH)
    order_index: int | None = Field(default=None, ge=0, le=2_147_483_647)
    is_required: bool = False
    default_value: Any = None


class ColumnUpdateIn(UpdateModel):
    """更新台账列请求模型，未提供的字段保持不变。"""

    NON_NULLABLE = frozenset(  # 不允许置空的字段名
        {
            "name",
            "data_type",
            "source",
            "agg",
            "order_index",
            "is_required",
        }
    )

    name: Label | None = None
    unit: Unit | None = None
    decimals: int | None = Field(default=None, ge=0, le=MAX_DECIMALS)
    data_type: ColumnType | None = None
    source: ColumnSource | None = None
    agg: AggFunc | None = None
    node_key: NodeKey | None = None
    formula: str | None = Field(default=None, max_length=MAX_FORMULA_LENGTH)
    order_index: int | None = Field(default=None, ge=0, le=2_147_483_647)
    is_required: bool | None = None
    default_value: Any = None


class ColumnReorderIn(InputModel):
    """台账列重排请求模型，指定目标列标识顺序。"""

    column_ids: list[uuid.UUID] = Field(max_length=MAX_REORDER_IDS)
