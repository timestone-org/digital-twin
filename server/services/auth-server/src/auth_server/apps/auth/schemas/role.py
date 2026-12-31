"""定义角色管理相关的请求与响应模型。"""

import uuid
from typing import Annotated

from pydantic import Field, StringConstraints

from auth_server.apps.auth.schemas.common import (
    InputModel,
    NotNull,
    OutputModel,
    Trimmed,
    Utc,
)

RoleName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=2,
        max_length=64,
        pattern=r"^[a-z][a-z0-9_]*$",
    ),
]
RoleDescription = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=255)
]


class RoleOut(OutputModel):
    """表示角色详情及关联权限码和用户数。"""

    id: uuid.UUID
    name: str
    description: str | None = None
    is_builtin: bool
    created_at: Utc
    updated_at: Utc
    permissions: list[str]
    user_count: int


class RoleCreateIn(InputModel):
    """表示创建角色的请求参数。"""

    name: RoleName
    description: RoleDescription | None = None
    codes: list[Trimmed] = Field(default_factory=list[str], max_length=200)


class RoleUpdateIn(InputModel):
    """表示更新角色的请求参数。"""

    name: Annotated[RoleName | None, NotNull] = None
    description: RoleDescription | None = None


class RolePermissionsIn(InputModel):
    """表示覆盖设置角色权限的请求参数。"""

    codes: list[Trimmed] = Field(default_factory=list[str], max_length=200)
