"""定义画布节点相关的入参与出参模型。"""

import uuid
from typing import Any, ClassVar

from pydantic import Field

from platform_server.apps.dashboard.schemas.binding import (
    BindingCreateIn,
    BindingOut,
)
from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    ModuleType,
    OutputModel,
    StableKey,
    UpdateModel,
    Utc,
)

MAX_DESIGN_EXTENT_PX = 100_000  # 节点坐标与尺寸上限


class NodeOut(OutputModel):
    """定义画布节点详情出参。"""

    id: uuid.UUID
    dashboard_id: uuid.UUID
    parent_id: uuid.UUID | None
    client_key: str | None
    module_type: str
    x_px: int = Field(validation_alias="x", serialization_alias="x")
    y_px: int = Field(validation_alias="y", serialization_alias="y")
    width_px: int = Field(validation_alias="w", serialization_alias="w")
    height_px: int = Field(validation_alias="h", serialization_alias="h")
    z_index: int
    is_visible: bool
    config_json: dict[str, Any]
    created_at: Utc
    updated_at: Utc
    bindings: list[BindingOut] = Field(default_factory=list[BindingOut])


_MIN_INT4 = -2_147_483_648  # 32 位有符号整数下限
_MAX_INT4 = 2_147_483_647  # 32 位有符号整数上限


class NodeCreateIn(InputModel):
    """定义新增画布节点的请求参数。"""

    parent_id: uuid.UUID | None = None
    client_key: StableKey | None = None
    module_type: ModuleType
    x_px: int = Field(
        validation_alias="x", ge=-MAX_DESIGN_EXTENT_PX, le=MAX_DESIGN_EXTENT_PX
    )
    y_px: int = Field(
        validation_alias="y", ge=-MAX_DESIGN_EXTENT_PX, le=MAX_DESIGN_EXTENT_PX
    )
    width_px: int = Field(validation_alias="w", ge=1, le=MAX_DESIGN_EXTENT_PX)
    height_px: int = Field(validation_alias="h", ge=1, le=MAX_DESIGN_EXTENT_PX)
    z_index: int = Field(default=0, ge=_MIN_INT4, le=_MAX_INT4)
    is_visible: bool = True
    config_json: dict[str, Any] = Field(default_factory=dict[str, Any])


class NodeUpdateIn(UpdateModel):
    """定义更新画布节点的请求参数。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset(  # 禁止显式置空的字段
        {
            "module_type",
            "x_px",
            "y_px",
            "width_px",
            "height_px",
            "z_index",
            "is_visible",
            "config_json",
        }
    )

    parent_id: uuid.UUID | None = None
    client_key: StableKey | None = None
    module_type: ModuleType | None = None
    x_px: int | None = Field(
        default=None,
        validation_alias="x",
        ge=-MAX_DESIGN_EXTENT_PX,
        le=MAX_DESIGN_EXTENT_PX,
    )
    y_px: int | None = Field(
        default=None,
        validation_alias="y",
        ge=-MAX_DESIGN_EXTENT_PX,
        le=MAX_DESIGN_EXTENT_PX,
    )
    width_px: int | None = Field(
        default=None, validation_alias="w", ge=1, le=MAX_DESIGN_EXTENT_PX
    )
    height_px: int | None = Field(
        default=None, validation_alias="h", ge=1, le=MAX_DESIGN_EXTENT_PX
    )
    z_index: int | None = Field(default=None, ge=_MIN_INT4, le=_MAX_INT4)
    is_visible: bool | None = None
    config_json: dict[str, Any] | None = None


class LayoutNodeIn(NodeCreateIn):
    """定义整树替换布局时的节点请求参数。"""

    id: uuid.UUID | None = None
    bindings: list[BindingCreateIn] = Field(
        default_factory=list[BindingCreateIn]
    )
