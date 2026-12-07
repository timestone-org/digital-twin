"""供 Agent 按位置定位节点的小型投影。"""

from uuid import UUID

from pydantic import Field

from platform_server.apps.dashboard.schemas.common import OutputModel


class OutlineNode(OutputModel):
    id: UUID
    parent_id: UUID | None
    client_key: str | None
    module_type: str
    title: str | None
    x_px: int = Field(alias="x")
    y_px: int = Field(alias="y")
    width_px: int = Field(alias="w")
    height_px: int = Field(alias="h")
    z_index: int
    is_visible: bool
    binding_count: int


class DashboardOutline(OutputModel):
    id: UUID
    row_version: int
    design_width: int
    design_height: int
    nodes: list[OutlineNode]
