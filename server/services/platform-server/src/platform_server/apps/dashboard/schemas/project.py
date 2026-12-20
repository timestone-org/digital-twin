"""定义项目相关的入参与出参模型。"""

import uuid
from typing import Any, ClassVar

from pydantic import Field

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    Label,
    OutputModel,
    UpdateModel,
    Utc,
)


class ProjectOut(OutputModel):
    """定义项目详情出参。"""

    id: uuid.UUID
    name: str
    description: str | None
    theme_json: dict[str, Any]
    brand_json: dict[str, Any]
    dashboard_count: int
    created_at: Utc
    updated_at: Utc


class ProjectCreateIn(InputModel):
    """定义创建项目的请求参数。"""

    name: Label
    description: str | None = Field(default=None, max_length=1024)
    theme_json: dict[str, Any] = Field(default_factory=dict[str, Any])
    brand_json: dict[str, Any] = Field(default_factory=dict[str, Any])


class ProjectUpdateIn(UpdateModel):
    """定义更新项目的请求参数。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset(  # 禁止显式置空的字段
        {"name", "theme_json", "brand_json"}
    )

    name: Label | None = None
    description: str | None = Field(default=None, max_length=1024)
    theme_json: dict[str, Any] | None = None
    brand_json: dict[str, Any] | None = None
