"""定义内置角色及其对应的权限码集合。"""

from auth_server.apps.auth.catalog.permissions import ALL_CODES, VIEW_CODES
from auth_server.apps.auth.catalog.specs import RoleSpec

ROLE_ADMIN = "admin"  # 管理员角色名
ROLE_VIEWER = "viewer"  # 只读用户角色名

ROLES: tuple[RoleSpec, ...] = (  # 内置角色定义
    RoleSpec(
        name=ROLE_ADMIN,
        description="管理员：持有全部权限码",
        codes=tuple(sorted(ALL_CODES)),
    ),
    RoleSpec(
        name=ROLE_VIEWER,
        description="只读用户：持有全部查看档权限码",
        codes=VIEW_CODES,
    ),
)
