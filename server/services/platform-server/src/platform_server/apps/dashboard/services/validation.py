"""提供大屏节点与绑定的汇总校验及异常抛出功能。"""

import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError, FieldError
from platform_server.apps.dashboard.errors import (
    BindingSourceInvalid,
    ClientKeyTaken,
    FieldKeyTaken,
    LayoutInvalid,
)
from platform_server.apps.dashboard.services.binding_rules import (
    check_compute_details,
    check_field_keys,
    check_sources,
    referenced_node_keys,
)
from platform_server.apps.dashboard.services.drafts import (
    BindingDraft,
    NodeDraft,
)
from platform_server.apps.dashboard.services.module_catalog import (
    ModuleCatalog,
)
from platform_server.apps.dashboard.services.node_rules import check_nodes
from platform_server.apps.dashboard.services.point_catalog import PointCatalog

CONFLICT_CODES: dict[str, type[AppError]] = {  # 键冲突问题码到异常类的映射
    "client_key_taken": ClientKeyTaken,
    "field_key_taken": FieldKeyTaken,
}
STRUCTURAL_CODES = frozenset(  # 节点树结构类校验问题码集合
    {
        "array_index_gap",
        "field_key_unknown",
        "module_type_unknown",
        "parent_cycle",
        "parent_is_self",
        "parent_not_found",
    }
)


type PointReferenceLocker = Callable[
    [AsyncSession, Sequence[str]], Awaitable[None]
]


async def _noop_lock_point_references(
    _session: AsyncSession, _node_keys: Sequence[str]
) -> None:
    """默认的空点位引用锁定回调。

    Args: _session, _node_keys。
    """
    return None  # noqa: RET501


@dataclass(frozen=True)
class ValidationContext:
    """封装大屏校验所需的外部目录与回调依赖。"""

    catalog: ModuleCatalog
    points: PointCatalog
    lock_point_references: PointReferenceLocker = _noop_lock_point_references


async def collect_binding_issues(
    *,
    bindings: Sequence[BindingDraft],
    module_types: dict[uuid.UUID, str],
    context: ValidationContext,
    session: AsyncSession | None = None,
) -> list[FieldError]:
    """汇总绑定的槽位归属、点位引用与派生规格校验问题。

    Args: bindings, module_types, context, session。
    """
    node_keys = referenced_node_keys(bindings)
    if session is not None and node_keys:
        await context.lock_point_references(session, sorted(node_keys))
    known = await context.points.known_node_keys(node_keys)
    return [
        *check_field_keys(
            bindings, module_types=module_types, catalog=context.catalog
        ),
        *check_sources(bindings, known_node_keys=known),
        *check_compute_details(
            bindings, module_types=module_types, catalog=context.catalog
        ),
    ]


async def collect_issues(
    *,
    nodes: Sequence[NodeDraft],
    bindings: Sequence[BindingDraft],
    context: ValidationContext,
    session: AsyncSession | None = None,
) -> list[FieldError]:
    """汇总节点树与绑定的全部校验问题。

    Args: nodes, bindings, context, session。
    """
    module_types = {node.node_id: node.module_type for node in nodes}
    binding_issues = await collect_binding_issues(
        bindings=bindings,
        module_types=module_types,
        context=context,
        session=session,
    )
    return [
        *check_nodes(nodes, catalog=context.catalog),
        *binding_issues,
    ]


def raise_if_invalid(issues: Sequence[FieldError]) -> None:
    """在存在校验问题时按类别抛出对应异常。

    Args: issues。
    """
    if not issues:
        return
    details = tuple(issues)
    conflict = next(
        (
            CONFLICT_CODES[issue.code]
            for issue in issues
            if issue.code in CONFLICT_CODES
        ),
        None,
    )
    if conflict is not None:
        raise conflict("这张大屏里已经有同名的键", details=details)
    if any(issue.code in STRUCTURAL_CODES for issue in issues):
        raise LayoutInvalid("节点树不合法", details=details)
    raise BindingSourceInvalid("绑定来源不合法", details=details)
