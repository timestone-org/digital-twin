"""定义 API 密钥管理接口的请求与响应模型。"""

import uuid
from typing import Annotated

from pydantic import Field, StringConstraints

from auth_server.apps.auth.models import NAME_MAX_LENGTH
from auth_server.apps.auth.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

KeyName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=NAME_MAX_LENGTH
    ),
]

MIN_TTL_DAYS = 1  # 密钥最短有效天数
MAX_TTL_DAYS = 3650  # 密钥最长有效天数


class ApiKeyCreateIn(InputModel):
    """创建 API 密钥的请求载荷。"""

    user_id: uuid.UUID
    name: KeyName
    expires_in_days: int | None = Field(ge=MIN_TTL_DAYS, le=MAX_TTL_DAYS)


class ApiKeyOut(OutputModel):
    """API 密钥的元信息响应。"""

    id: uuid.UUID
    user_id: uuid.UUID
    name: str
    prefix: str
    is_active: bool
    expires_at: Utc | None = None
    last_used_at: Utc | None = None
    revoked_at: Utc | None = None
    created_at: Utc


class ApiKeySecretOut(OutputModel):
    """签发 API 密钥时包含明文的响应。"""

    api_key: ApiKeyOut
    secret: str


class ApiKeyFilters(InputModel):
    """API 密钥列表查询的过滤条件。"""

    user_id: uuid.UUID | None = None
    should_include_revoked: bool = False
