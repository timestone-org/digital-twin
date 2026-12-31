"""将内置路由规则目录转换为权限匹配视图，供各路由矩阵契约测试复用。"""

from auth_server.apps.auth import catalog
from auth_server.apps.auth.services.matching import RuleView


def catalog_rule_views() -> list[RuleView]:
    """返回内置路由规则目录对应的匹配视图列表。"""
    return [
        RuleView(
            path_pattern=spec.path_pattern,
            http_method=spec.http_method,
            permission_codes=frozenset(spec.codes),
            match_mode=spec.match_mode,
            priority=spec.priority,
        )
        for spec in catalog.ROUTE_RULES
    ]
