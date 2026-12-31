"""提供整屏模板的数据访问能力。"""

from sqlalchemy import Select, select
from sqlalchemy.orm import defer

from lib.db import CrudBase
from platform_server.apps.dashboard.models import DashboardTemplate

DEFAULT_ORDER = (  # 模板列表默认排序规则
    DashboardTemplate.created_at.desc(),
    DashboardTemplate.id.desc(),
)


class TemplateCrud(CrudBase[DashboardTemplate]):
    """管理整屏模板的数据访问对象。"""

    def __init__(self) -> None:
        """初始化模板数据访问对象。"""
        super().__init__(DashboardTemplate)

    @staticmethod
    def build_query(
        *, category: str | None
    ) -> Select[tuple[DashboardTemplate]]:
        """按分类构造模板列表查询条件。

        Args: category。
        """
        statement = select(DashboardTemplate).options(
            defer(DashboardTemplate.payload_json)
        )
        if category is not None:
            statement = statement.where(DashboardTemplate.category == category)
        return statement.order_by(*DEFAULT_ORDER)


template_crud = TemplateCrud()
