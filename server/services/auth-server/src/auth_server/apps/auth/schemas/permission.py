"""定义权限目录相关的只读响应模型。"""

import uuid
from typing import Literal

from auth_server.apps.auth.schemas.common import OutputModel

PermissionKind = Literal["view", "manage", "operate", "admin"]


class PermissionOut(OutputModel):
    """表示单条权限码及其分组信息。"""

    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    group_code: str
    group_label: str
    sort_order: int
    kind: PermissionKind
    is_builtin: bool


class PermissionGroupOut(OutputModel):
    """表示权限目录中的一个分组。"""

    code: str
    label: str
    items: list[PermissionOut]


class PermissionCatalogOut(OutputModel):
    """表示权限目录的扁平列表与分组视图。"""

    items: list[PermissionOut]
    groups: list[PermissionGroupOut]


class PermissionCodesOut(OutputModel):
    """表示全量权限码集合。"""

    codes: list[str]
