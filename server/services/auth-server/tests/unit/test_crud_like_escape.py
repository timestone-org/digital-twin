"""认证服务搜索过滤的 LIKE 通配符转义单测（BUG-029）。"""

from typing import Any

from sqlalchemy import Select
from sqlalchemy.dialects import postgresql

from auth_server.apps.auth.crud import role_crud, route_rule_crud, user_crud


def _compile_pg(statement: Select[Any]) -> tuple[str, dict[str, object]]:
    compiled = statement.compile(dialect=postgresql.asyncpg.dialect())
    return str(compiled), dict(compiled.params)


def test_user_role_and_route_rule_search_escape_like_wildcards() -> None:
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
