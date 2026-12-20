"""定义项目自定义主题相关的入参与出参模型。"""

import uuid
from typing import Any, ClassVar, Literal

from pydantic import Field

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    Label,
    OutputModel,
    UpdateModel,
)

# 明暗主题模式字面量
ThemeMode = Literal["dark", "light"]
THEME_MODES: tuple[str, ...] = ("dark", "light")  # 支持的主题模式取值


class ThemeOut(OutputModel):
    """定义项目自定义主题详情出参。"""

    id: uuid.UUID
    name: str
    mode: ThemeMode
    tokens: dict[str, Any]


class ThemeCreateIn(InputModel):
    """定义创建自定义主题的请求参数。"""

    name: Label
    mode: ThemeMode
    tokens: dict[str, Any] = Field(default_factory=dict[str, Any])


class ThemeUpdateIn(UpdateModel):
    """定义更新自定义主题的请求参数。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset(  # 禁止显式置空的字段
        {"name", "mode", "tokens"}
    )

    name: Label | None = None
    mode: ThemeMode | None = None
    tokens: dict[str, Any] | None = None
