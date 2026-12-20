"""定义供定位节点使用的大屏大纲投影模型。"""

from uuid import UUID

from pydantic import Field

from platform_server.apps.dashboard.schemas.common import OutputModel


class OutlineNode(OutputModel):
    """定义大纲视图中的单个节点摘要。"""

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
    """定义大屏大纲投影出参。"""

    id: UUID
    row_version: int
    design_width: int
    design_height: int
    nodes: list[OutlineNode]
