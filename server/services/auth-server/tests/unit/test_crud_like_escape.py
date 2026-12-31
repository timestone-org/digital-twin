"""验证认证服务搜索过滤对 LIKE 通配符的转义契约。"""

from typing import Any

from sqlalchemy import Select
from sqlalchemy.dialects import postgresql

from auth_server.apps.auth.crud import role_crud, route_rule_crud, user_crud


def _compile_pg(statement: Select[Any]) -> tuple[str, dict[str, object]]:
    """将查询语句编译为 PostgreSQL 方言 SQL 与参数。

    Args: statement。
    """
    compiled = statement.compile(dialect=postgresql.asyncpg.dialect())
    return str(compiled), dict(compiled.params)


def test_user_role_and_route_rule_search_escape_like_wildcards() -> None:
    """验证用户、角色和路由规则搜索均转义 LIKE 通配符。"""
    keyword = r"ac_01%50\x"
    expected_pattern = r"%ac\_01\%50\\x%"

    queries: tuple[Select[Any], ...] = (
        user_crud.build_query(keyword=keyword, is_active=None, role_id=None),
        role_crud.build_query(keyword=keyword),
        route_rule_crud.build_query(keyword=keyword, is_enabled=None),
    )
    for statement in queries:
        sql, params = _compile_pg(statement)
        assert "ESCAPE '\\\\'" in sql
        assert expected_pattern in params.values()
