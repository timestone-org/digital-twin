"""定义整屏模板库的入参与出参模型。"""

import uuid
from typing import Annotated

from pydantic import Field, StringConstraints

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    Label,
    OutputModel,
    Utc,
)
from platform_server.apps.dashboard.schemas.transfer import (
    MAX_DESCRIPTION_LENGTH,
    DashboardExportOut,
    InteractionNodeMap,
)

# 模板分类筛选标签字段
Category = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
]


class TemplateSummaryOut(OutputModel):
    """定义模板列表项出参。"""

    id: uuid.UUID
    name: str
    description: str | None
    category: str | None
    thumbnail: str | None
    source_project_id: uuid.UUID | None
    created_at: Utc
    updated_at: Utc


class TemplateOut(TemplateSummaryOut):
    """定义包含整屏文档的模板详情出参。"""

    payload: DashboardExportOut


class TemplateCreateIn(InputModel):
    """定义从现有大屏创建模板的请求参数。"""

    source_dashboard_id: uuid.UUID
    name: Label
    category: Category | None = None
    description: str | None = Field(
        default=None, max_length=MAX_DESCRIPTION_LENGTH
    )


class TemplateInstantiateIn(InputModel):
    """定义将模板实例化为新大屏的请求参数。"""

    target_project_id: uuid.UUID
    name: Label | None = None
    interaction_node_map: InteractionNodeMap | None = None
