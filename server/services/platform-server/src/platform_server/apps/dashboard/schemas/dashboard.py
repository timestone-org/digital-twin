"""定义大屏相关的入参与出参模型。"""

import uuid
from typing import Any, ClassVar

from pydantic import Field

from platform_server.apps.dashboard.models.dashboard import (
    DEFAULT_DESIGN_HEIGHT,
    DEFAULT_DESIGN_WIDTH,
)
from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    Label,
    OutputModel,
    UpdateModel,
    Utc,
)
from platform_server.apps.dashboard.schemas.node import (
    LayoutNodeIn,
    NodeOut,
)

MIN_DESIGN_EXTENT_PX = 320  # 画布设计边长下限
MAX_DESIGN_EXTENT_PX = 20_000  # 画布设计边长上限
MAX_NODES_PER_DASHBOARD = 2000  # 单屏节点数量上限


class DashboardFieldsOut(OutputModel):
    """定义大屏列表项与详情共有的基础字段。"""

    id: uuid.UUID
    project_id: uuid.UUID
    name: str
    description: str | None
    design_width: int
    design_height: int
    row_version: int
    schema_version: int
    is_public: bool
    node_count: int
    created_at: Utc
    updated_at: Utc


class DashboardSummaryOut(DashboardFieldsOut):
    """定义大屏列表项出参。"""

    # 是否存在缩略图
    has_thumbnail: bool


class DashboardOut(DashboardFieldsOut):
    """定义包含完整节点树的大屏详情出参。"""

    theme_json: dict[str, Any]
    chrome_json: dict[str, Any]
    nodes: list[NodeOut] = Field(default_factory=list[NodeOut])


class DashboardCreateIn(InputModel):
    """定义创建大屏的请求参数。"""

    project_id: uuid.UUID
    name: Label
    description: str | None = Field(default=None, max_length=1024)
    design_width: int = Field(
        default=DEFAULT_DESIGN_WIDTH,
        ge=MIN_DESIGN_EXTENT_PX,
        le=MAX_DESIGN_EXTENT_PX,
    )
    design_height: int = Field(
        default=DEFAULT_DESIGN_HEIGHT,
        ge=MIN_DESIGN_EXTENT_PX,
        le=MAX_DESIGN_EXTENT_PX,
    )
    theme_json: dict[str, Any] = Field(default_factory=dict[str, Any])
    chrome_json: dict[str, Any] = Field(default_factory=dict[str, Any])


class DashboardUpdateIn(UpdateModel):
    """定义更新大屏元数据的请求参数。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset(  # 禁止显式置空的字段
        {
            "name",
            "design_width",
            "design_height",
            "theme_json",
            "chrome_json",
            "schema_version",
        }
    )

    name: Label | None = None
    description: str | None = Field(default=None, max_length=1024)
    design_width: int | None = Field(
        default=None, ge=MIN_DESIGN_EXTENT_PX, le=MAX_DESIGN_EXTENT_PX
    )
    design_height: int | None = Field(
        default=None, ge=MIN_DESIGN_EXTENT_PX, le=MAX_DESIGN_EXTENT_PX
    )
    theme_json: dict[str, Any] | None = None
    chrome_json: dict[str, Any] | None = None
    schema_version: int | None = Field(default=None, ge=1, le=2_147_483_647)
    expected_version: int | None = Field(
        default=None,
        ge=1,
        le=2_147_483_647,
        description="给了就做版本断言，与当前行版本不符即 409",
    )


class ReplaceLayoutIn(InputModel):
    """定义整树替换大屏布局的请求参数。"""

    expected_version: int = Field(ge=1, le=2_147_483_647)
    schema_version: int | None = Field(default=None, ge=1, le=2_147_483_647)
    nodes: list[LayoutNodeIn] = Field(max_length=MAX_NODES_PER_DASHBOARD)


class LayoutIssueOut(OutputModel):
    """定义布局自检发现的单条引用问题。"""

    field: str
    code: str
    message: str


class ValidationReportOut(OutputModel):
    """定义大屏布局自检报告出参。"""

    dashboard_id: uuid.UUID
    is_valid: bool
    issues: list[LayoutIssueOut]
