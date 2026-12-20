"""提供路由鉴权规则的数据访问能力。"""

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.models import RouteRule
from lib.db import LIKE_ESCAPE, CrudBase, escape_like

SORTABLE = {  # 可排序字段
    "priority": RouteRule.priority,
    "path_pattern": RouteRule.path_pattern,
    "created_at": RouteRule.created_at,
}
DEFAULT_ORDER = (  # 默认排序规则
    RouteRule.priority.desc(),
    RouteRule.path_pattern.asc(),
    RouteRule.http_method.asc(),
)


class RouteRuleCrud(CrudBase[RouteRule]):
    """管理路由鉴权规则数据访问。"""

    def __init__(self) -> None:
        """初始化路由鉴权规则数据访问对象。"""
        super().__init__(RouteRule)

    async def list_enabled(self, session: AsyncSession) -> list[RouteRule]:
        """按匹配优先级顺序查询全部已启用路由规则。

        Args: session。
        """
        result = await session.execute(
            select(RouteRule)
            .where(RouteRule.is_enabled.is_(True))
            .order_by(
                RouteRule.priority.desc(),
                func.length(RouteRule.path_pattern).desc(),
                RouteRule.path_pattern.asc(),
                RouteRule.http_method.asc(),
            )
        )
        return list(result.scalars().all())

    async def get_by_key(
        self, session: AsyncSession, *, path_pattern: str, method: str
    ) -> RouteRule | None:
        """按路径模式与 HTTP 方法查询路由规则。

        Args: session, path_pattern, method。
        """
        result = await session.execute(
            select(RouteRule).where(
                RouteRule.path_pattern == path_pattern,
                RouteRule.http_method == method,
            )
        )
        return result.scalars().one_or_none()

    @staticmethod
    def build_query(
        *, keyword: str | None, is_enabled: bool | None
    ) -> Select[tuple[RouteRule]]:
        """按筛选条件构造路由规则列表查询。

        Args: keyword, is_enabled。
        """
        statement = select(RouteRule)
        if keyword:
            pattern = f"%{escape_like(keyword.lower())}%"
            statement = statement.where(
                func.lower(RouteRule.path_pattern).like(
                    pattern, escape=LIKE_ESCAPE
                )
            )
        if is_enabled is not None:
            statement = statement.where(RouteRule.is_enabled.is_(is_enabled))
        return statement


route_rule_crud = RouteRuleCrud()
