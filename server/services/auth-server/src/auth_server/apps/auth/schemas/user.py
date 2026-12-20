"""定义用户管理与自助注册相关的请求与响应模型。"""

import uuid
from typing import Annotated

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints

from auth_server.apps.auth.schemas.common import (
    InputModel,
    NotNull,
    OutputModel,
    Trimmed,
    Utc,
)
from auth_server.apps.auth.schemas.password import RawPassword

Username = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=3,
        max_length=64,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    ),
]
DisplayName = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=64)
]
Phone = Annotated[str, StringConstraints(strip_whitespace=True, max_length=32)]
Url = Annotated[str, StringConstraints(strip_whitespace=True, max_length=512)]


class RoleRef(OutputModel):
    """表示角色的基础引用信息。"""

    id: uuid.UUID
    name: str
    description: str | None = None
    is_builtin: bool


class UserOut(OutputModel):
    """表示用户基础对外信息。"""

    id: uuid.UUID
    username: str
    email: str
    full_name: str | None = None
    avatar_url: str | None = None
    phone: str | None = None
    is_active: bool
    last_login_at: Utc | None = None
    created_at: Utc
    updated_at: Utc
    role: RoleRef


class UserListItemOut(UserOut):
    """表示用户列表项及直接权限数量。"""

    direct_permission_count: int


class UserDetailOut(UserOut):
    """表示包含角色权限、直接权限与并集权限的用户详情。"""

    role_permissions: list[str]
    direct_permissions: list[str]
    permissions: list[str]


class UserCreateIn(InputModel):
    """表示管理员创建用户的请求参数。"""

    username: Username
    email: EmailStr
    password: RawPassword
    role_id: uuid.UUID
    full_name: DisplayName | None = None
    phone: Phone | None = None
    is_active: bool = True


class RegistrationIn(InputModel):
    """表示用户自助注册的请求参数。"""

    username: Username
    email: EmailStr
    password: RawPassword
    full_name: DisplayName | None = None


class UserUpdateIn(InputModel):
    """表示管理员更新用户资料的请求参数。"""

    email: Annotated[EmailStr | None, NotNull] = None
    full_name: DisplayName | None = None
    avatar_url: Url | None = None
    phone: Phone | None = None


class MeUpdateIn(InputModel):
    """表示当前用户更新自身资料的请求参数。"""

    email: Annotated[EmailStr | None, NotNull] = None
    full_name: DisplayName | None = None
    avatar_url: Url | None = None
    phone: Phone | None = None


class ChangePasswordIn(InputModel):
    """表示修改自身口令的请求参数。"""

    current_password: str = Field(min_length=1, max_length=128)
    new_password: RawPassword


class ResetPasswordIn(InputModel):
    """表示管理员重置用户口令的请求参数。"""

    new_password: RawPassword


class AssignRoleIn(InputModel):
    """表示为用户指派角色的请求参数。"""

    role_id: uuid.UUID


class SetPermissionsIn(InputModel):
    """表示覆盖设置用户直接权限的请求参数。"""

    codes: list[Trimmed] = Field(default_factory=list[str], max_length=200)


class UserFilters(BaseModel):
    """表示用户列表的过滤条件。"""

    model_config = ConfigDict(extra="ignore")

    q: Trimmed | None = None
    is_active: bool | None = None
    role_id: uuid.UUID | None = None
