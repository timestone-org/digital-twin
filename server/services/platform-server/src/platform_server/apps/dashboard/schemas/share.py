"""定义大屏发布状态与匿名公开访问的响应模型。"""

import uuid
from typing import Any, Literal

from pydantic import Field, JsonValue

from platform_server.apps.dashboard.schemas.common import OutputModel, Utc
from platform_server.apps.dashboard.source_kinds import SourceKind


class DashboardShareOut(OutputModel):
    """定义大屏发布或取消发布后的公开状态。"""

    dashboard_id: uuid.UUID
    is_public: bool
    public_token: str | None
    updated_at: Utc


class UnpublishedJumpTargetOut(OutputModel):
    """定义当前大屏引用的未公开跳转目标信息。"""

    dashboard_id: uuid.UUID
    name: str
    project_name: str


class DashboardPublicationStateOut(DashboardShareOut):
    """定义已授权读取的大屏发布状态及未公开目标提示。"""

    unpublished_targets: list[UnpublishedJumpTargetOut] = Field(
        default_factory=list[UnpublishedJumpTargetOut]
    )


class PublicBindingOut(OutputModel):
    """定义公开大屏节点下的单条数据绑定出参。"""

    id: uuid.UUID
    field_key: str
    source_kind: SourceKind
    node_key: str | None
    static_value_json: Any = None
    compute_json: dict[str, Any] | None
    detail_json: dict[str, Any] | None
    transform_json: dict[str, Any] | None


class PublicNodeOut(OutputModel):
    """定义公开大屏中的单个画布节点出参。"""

    id: uuid.UUID
    parent_id: uuid.UUID | None
    client_key: str | None
    module_type: str
    x_px: int = Field(serialization_alias="x")
    y_px: int = Field(serialization_alias="y")
    width_px: int = Field(serialization_alias="w")
    height_px: int = Field(serialization_alias="h")
    z_index: int
    is_visible: bool
    config_json: dict[str, Any]
    bindings: list[PublicBindingOut] = Field(
        default_factory=list[PublicBindingOut]
    )


class PublicDashboardOut(OutputModel):
    """定义匿名访问的公开大屏详情出参。"""

    name: str
    description: str | None
    design_width: int
    design_height: int
    schema_version: int
    theme_json: dict[str, Any]
    chrome_json: dict[str, Any]
    updated_at: Utc
    nodes: list[PublicNodeOut] = Field(default_factory=list[PublicNodeOut])


class PublicDatasetLatestItemOut(OutputModel):
    """定义公开大屏单条台账列绑定的最新值。"""

    dataset_key: str
    status: Literal["ok", "error"]
    value: JsonValue = None
    ts: Utc | None = None
    stale_at: Utc | None = None
    message: str | None = None


class PublicDatasetLatestOut(OutputModel):
    """定义公开大屏绑定的全部台账列最新值集合。"""

    items: list[PublicDatasetLatestItemOut]
