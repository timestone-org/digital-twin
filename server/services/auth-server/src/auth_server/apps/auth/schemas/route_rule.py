"""定义路由鉴权规则相关的请求与响应模型。"""

import uuid
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from auth_server.apps.auth.schemas.common import (
    InputModel,
    NotNull,
    OutputModel,
    Trimmed,
    Utc,
)

MatchMode = Literal["all", "any"]
HttpMethod = Literal[
    "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "*"
]

PRIORITY_MAX = 2_147_483_647  # 规则优先级上限

PathPattern = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=255, pattern=r"^/"
    ),
]


class RouteRuleOut(OutputModel):
    """表示单条路由鉴权规则。"""

    id: uuid.UUID
    path_pattern: str
    http_method: HttpMethod
    permission_codes: list[str]
    match_mode: MatchMode
    priority: int
    is_enabled: bool
    is_builtin: bool
    description: str | None = None
    created_at: Utc
    updated_at: Utc


class RouteRuleCreateIn(InputModel):
    """表示新增路由鉴权规则的请求参数。"""

    path_pattern: PathPattern
    http_method: HttpMethod
    permission_codes: list[Trimmed] = Field(
        default_factory=list[str], max_length=50
    )
    match_mode: MatchMode = "all"
    priority: int = Field(default=0, ge=0, le=PRIORITY_MAX)
    is_enabled: bool = True
    description: Trimmed | None = Field(default=None, max_length=255)


class RouteRuleUpdateIn(InputModel):
    """表示更新路由鉴权规则的请求参数。"""

    path_pattern: Annotated[PathPattern | None, NotNull] = None
    http_method: Annotated[HttpMethod | None, NotNull] = None
    permission_codes: Annotated[list[Trimmed] | None, NotNull] = Field(
        default=None, max_length=50
    )
    match_mode: Annotated[MatchMode | None, NotNull] = None
    priority: Annotated[int | None, NotNull] = Field(
        default=None, ge=0, le=PRIORITY_MAX
    )
    is_enabled: Annotated[bool | None, NotNull] = None
    description: Trimmed | None = Field(default=None, max_length=255)
