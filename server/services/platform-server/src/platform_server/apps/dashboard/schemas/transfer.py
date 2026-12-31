"""定义大屏复制、导出与导入相关的入参与出参模型。"""

import uuid
from typing import Annotated, Any

from pydantic import Field, StringConstraints

from platform_server.apps.dashboard.schemas.common import (
    FieldKey,
    InputModel,
    Label,
    ModuleType,
    NodeKey,
    OutputModel,
    StableKey,
)
from platform_server.apps.dashboard.schemas.dashboard import (
    MAX_DESIGN_EXTENT_PX,
    MAX_NODES_PER_DASHBOARD,
    MIN_DESIGN_EXTENT_PX,
    DashboardOut,
)
from platform_server.apps.dashboard.schemas.node import (
    MAX_DESIGN_EXTENT_PX as MAX_NODE_EXTENT_PX,
)
from platform_server.apps.dashboard.source_kinds import SourceKind

# 旧版运行时节点引用字段
LegacyNodeRef = Annotated[str, StringConstraints(min_length=1, max_length=128)]
InteractionNodeMap = Annotated[
    dict[LegacyNodeRef, StableKey], Field(max_length=MAX_NODES_PER_DASHBOARD)
]

MAX_DESCRIPTION_LENGTH = 1024  # 大屏描述最大长度
COPY_NAME_SUFFIX = " 副本"  # 复制大屏默认名称后缀


class ExportBindingIn(InputModel):
    """定义导出文档中的单条数据绑定模型。"""

    field_key: FieldKey
    source_kind: SourceKind
    node_key: NodeKey | None = None
    static_value_json: Any = None
    compute_json: dict[str, Any] | None = None
    detail_json: dict[str, Any] | None = None
    transform_json: dict[str, Any] | None = None


class ExportNodeIn(InputModel):
    """定义导出文档中的单个画布节点模型。"""

    client_key: StableKey
    parent_key: StableKey | None = None
    module_type: ModuleType
    x_px: int = Field(
        validation_alias="x",
        serialization_alias="x",
        ge=-MAX_NODE_EXTENT_PX,
        le=MAX_NODE_EXTENT_PX,
    )
    y_px: int = Field(
        validation_alias="y",
        serialization_alias="y",
        ge=-MAX_NODE_EXTENT_PX,
        le=MAX_NODE_EXTENT_PX,
    )
    width_px: int = Field(
        validation_alias="w",
        serialization_alias="w",
        ge=1,
        le=MAX_NODE_EXTENT_PX,
    )
    height_px: int = Field(
        validation_alias="h",
        serialization_alias="h",
        ge=1,
        le=MAX_NODE_EXTENT_PX,
    )
    z_index: int = Field(default=0, ge=-2_147_483_648, le=2_147_483_647)
    is_visible: bool = True
    config_json: dict[str, Any] = Field(default_factory=dict[str, Any])
    bindings: list[ExportBindingIn] = Field(
        default_factory=list[ExportBindingIn]
    )


class DashboardExportIn(InputModel):
    """定义可移植的大屏导出文档输入模型。"""

    schema_version: int = Field(ge=1, le=2_147_483_647)
    name: Label
    description: str | None = Field(
        default=None, max_length=MAX_DESCRIPTION_LENGTH
    )
    design_width: int = Field(ge=MIN_DESIGN_EXTENT_PX, le=MAX_DESIGN_EXTENT_PX)
    design_height: int = Field(ge=MIN_DESIGN_EXTENT_PX, le=MAX_DESIGN_EXTENT_PX)
    theme_json: dict[str, Any] = Field(default_factory=dict[str, Any])
    chrome_json: dict[str, Any] = Field(default_factory=dict[str, Any])
    nodes: list[ExportNodeIn] = Field(
        default_factory=list[ExportNodeIn], max_length=MAX_NODES_PER_DASHBOARD
    )


class DashboardExportOut(DashboardExportIn):
    """定义大屏导出文档输出模型。"""


class DashboardExportOptionsIn(InputModel):
    """定义导出大屏时的点位绑定筛选选项。"""

    should_include_point_bindings: bool = Field(
        default=True,
        validation_alias="include_point_bindings",
        serialization_alias="include_point_bindings",
        description="是否保留实时、历史点位绑定及依赖它们的派生绑定",
    )


class DuplicateDashboardIn(InputModel):
    """定义复制大屏的请求参数。"""

    new_name: Label | None = None
    target_project_id: uuid.UUID | None = None
    should_include_point_bindings: bool = Field(
        default=True,
        validation_alias="include_point_bindings",
        serialization_alias="include_point_bindings",
        description="是否复制实时、历史点位绑定及依赖它们的派生绑定",
    )


class DashboardImportIn(InputModel):
    """定义导入大屏文档的请求参数。"""

    project_id: uuid.UUID
    payload: DashboardExportIn
    new_name: Label | None = None
    target_dashboard_id: uuid.UUID | None = None
    interaction_node_map: InteractionNodeMap | None = None
    should_include_point_bindings: bool = Field(
        default=True,
        validation_alias="include_point_bindings",
        serialization_alias="include_point_bindings",
        description="是否导入实时、历史点位绑定及依赖它们的派生绑定",
    )


class UnresolvedBindingOut(OutputModel):
    """定义导入时未解析到本部署点位的绑定信息。"""

    node_key: str
    field_key: str
    source_kind: SourceKind
    reason: str


class ComputedBindingWarningOut(OutputModel):
    """定义导入时保留的派生绑定规格告警。"""

    node_client_key: str
    module_type: str
    field_key: str
    field: str
    reason: str
    message: str


class DashboardImportOut(DashboardOut):
    """定义导入大屏后的结果出参。"""

    unresolved_bindings: list[UnresolvedBindingOut] = Field(
        default_factory=list[UnresolvedBindingOut]
    )
    computed_binding_warnings: list[ComputedBindingWarningOut] = Field(
        default_factory=list[ComputedBindingWarningOut]
    )
