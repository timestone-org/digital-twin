"""提供权限目录的只读查询与分组能力。"""

from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import permission_crud
from auth_server.apps.auth.schemas import (
    PermissionCatalogOut,
    PermissionGroupOut,
    PermissionOut,
)
from auth_server.apps.auth.services.presenters import to_permission_out


async def get_catalog(session: AsyncSession) -> PermissionCatalogOut:
    """查询全量权限目录及分组视图。

    Args: session。
    """
    rows = await permission_crud.list_all(session)
    items = [to_permission_out(row) for row in rows]
    return PermissionCatalogOut(items=items, groups=_group(items))


def _group(items: list[PermissionOut]) -> list[PermissionGroupOut]:
    """按分组编码整理权限输出列表。

    Args: items。
    """
    order: list[str] = []
    buckets: dict[str, list[PermissionOut]] = {}
    labels: dict[str, str] = {}
    for item in items:
        if item.group_code not in buckets:
            buckets[item.group_code] = []
            labels[item.group_code] = item.group_label
            order.append(item.group_code)
        buckets[item.group_code].append(item)
    return [
        PermissionGroupOut(code=code, label=labels[code], items=buckets[code])
        for code in order
    ]
