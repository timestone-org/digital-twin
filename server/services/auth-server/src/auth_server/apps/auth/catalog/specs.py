"""定义权限目录、内置角色、路由规则与权限分组的数据规格。"""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class PermissionSpec:
    """表示单条权限码规格（`kind` 分档见 CONTEXT.md）。"""

    code: str
    name: str
    kind: str
    group_code: str
    group_label: str
    sort_order: int
    description: str


@dataclass(frozen=True)
class RoleSpec:
    """表示内置角色及其权限码集合规格。"""

    name: str
    description: str
    codes: tuple[str, ...]


@dataclass(frozen=True)
class RouteRuleSpec:
    """表示单条内置路由鉴权规则规格（空 `codes` 允许任意已登录用户）。"""

    path_pattern: str
    http_method: str
    codes: tuple[str, ...] = ()
    match_mode: str = "all"
    priority: int = 0
    description: str = ""


@dataclass(frozen=True)
class PermissionGroup:
    """表示权限分组及其下属权限码规格。"""

    code: str
    label: str
    items: tuple[PermissionSpec, ...] = field(default_factory=tuple)
