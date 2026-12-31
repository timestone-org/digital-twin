"""提供大屏节点逐条绑定的查询、创建、更新与删除服务。"""

import uuid
from collections.abc import Sequence

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.crud import binding_crud
from platform_server.apps.dashboard.errors import (
    BindingNotFound,
    FieldKeyTaken,
)
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas import (
    BindingCreateIn,
    BindingOut,
    BindingUpdateIn,
)
from platform_server.apps.dashboard.services.binding_rules import (
    check_field_keys,
)
from platform_server.apps.dashboard.services.changes import given_changes
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
)
from platform_server.apps.dashboard.services.drafts import (
    binding_draft_of,
    same_compute_payload,
)
from platform_server.apps.dashboard.services.node_service import (
    locked_node,
    require_node,
)
from platform_server.apps.dashboard.services.presenters import to_binding_out
from platform_server.apps.dashboard.services.state import binding_drafts
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
    collect_binding_issues,
    raise_if_invalid,
)

_logger = get_logger("platform.dashboard.binding")


async def list_bindings(
    session: AsyncSession, *, node_id: uuid.UUID
) -> list[BindingOut]:
    """按节点查询全部绑定列表。

    Args: session, node_id。
    """
    node = await require_node(session, node_id)
    rows = await binding_crud.list_by_nodes(session, [node.id])
    return [to_binding_out(item) for item in rows]


async def create_binding(
    session: AsyncSession,
    *,
    node_id: uuid.UUID,
    payload: BindingCreateIn,
    context: ValidationContext,
) -> BindingOut:
    """为指定节点创建绑定并推进大屏版本。

    Args: session, node_id, payload, context。
    """
    node, dashboard = await locked_node(session, node_id)
    siblings = await binding_crud.list_by_nodes(session, [node.id])
    binding = DashboardBinding(
        id=payload.id or uuid7(),
        node_id=node.id,
        field_key=payload.field_key,
        source_kind=payload.source_kind,
        node_key=payload.node_key,
        static_value_json=payload.static_value_json,
        compute_json=payload.compute_json,
        detail_json=payload.detail_json,
        transform_json=payload.transform_json,
    )
    await _check(
        session=session,
        node=node,
        siblings=siblings,
        binding=binding,
        context=context,
        should_check_compute=True,
    )
    binding_crud.add(session, binding)
    bump_version(dashboard)
    await _flush(session)
    _logger.info(
        "dashboard_binding_created", "绑定已创建", binding_id=str(binding.id)
    )
    return to_binding_out(binding)


async def update_binding(
    session: AsyncSession,
    *,
    binding_id: uuid.UUID,
    payload: BindingUpdateIn,
    context: ValidationContext,
) -> BindingOut:
    """更新绑定内容并按变更范围校验。

    Args: session, binding_id, payload, context。
    """
    binding, dashboard = await locked_binding(session, binding_id)
    node = await require_node(session, binding.node_id)
    siblings = await binding_crud.list_by_nodes(session, [node.id])
    previous = binding_draft_of(binding, field_path="")
    changes = given_changes(payload)
    binding_crud.apply_changes(binding, changes)
    if (
        previous.source_kind == "opcua"
        and binding.source_kind != "opcua"
        and "node_key" not in changes
    ):
        binding.node_key = None
    await _check(
        session=session,
        node=node,
        siblings=siblings,
        binding=binding,
        context=context,
        should_check_compute=(
            previous.source_kind != binding.source_kind
            or not same_compute_payload(
                previous.compute_json, binding.compute_json
            )
        ),
    )
    bump_version(dashboard)
    await _flush(session)
    _logger.info(
        "dashboard_binding_updated", "绑定已更新", binding_id=str(binding.id)
    )
    return to_binding_out(binding)


async def delete_binding(
    session: AsyncSession,
    *,
    binding_id: uuid.UUID,
    context: ValidationContext | None = None,
) -> None:
    """删除绑定并在提供校验上下文时检查剩余槽位合法性。

    Args: session, binding_id, context。
    """
    binding, dashboard = await locked_binding(session, binding_id)
    if context is not None:
        node = await require_node(session, binding.node_id)
        siblings = await binding_crud.list_by_nodes(session, [node.id])
        remaining = binding_drafts(siblings, dropped_id=binding.id)
        raise_if_invalid(
            check_field_keys(
                remaining,
                module_types={node.id: node.module_type},
                catalog=context.catalog,
            )
        )
    bump_version(dashboard)
    _logger.info(
        "dashboard_binding_deleted", "绑定已删除", binding_id=str(binding.id)
    )
    await binding_crud.delete(session, binding)


async def locked_binding(
    session: AsyncSession, binding_id: uuid.UUID
) -> tuple[DashboardBinding, Dashboard]:
    """查询绑定并对其所属大屏加锁。

    Args: session, binding_id。
    """
    dashboard_id = await binding_crud.dashboard_id_of(session, binding_id)
    if dashboard_id is None:
        raise BindingNotFound("绑定不存在")
    dashboard = await locked_dashboard(session, dashboard_id)
    return await require_binding(session, binding_id), dashboard


async def require_binding(
    session: AsyncSession, binding_id: uuid.UUID
) -> DashboardBinding:
    """按标识获取绑定，不存在时抛出未找到错误。

    Args: session, binding_id。
    """
    binding = await binding_crud.get(session, binding_id)
    if binding is None:
        raise BindingNotFound("绑定不存在")
    return binding


async def _check(
    *,
    session: AsyncSession,
    node: DashboardNode,
    siblings: Sequence[DashboardBinding],
    binding: DashboardBinding,
    context: ValidationContext,
    should_check_compute: bool,
) -> None:
    """对变更后的节点绑定集合执行完整校验。

    Args: session, node, siblings, binding, context, should_check_compute。
    """
    draft = binding_draft_of(
        binding,
        field_path="",
        should_check_compute_details=should_check_compute,
    )
    others = [item for item in siblings if item.id != binding.id]
    raise_if_invalid(
        await collect_binding_issues(
            bindings=binding_drafts(others, replaced=draft),
            module_types={node.id: node.module_type},
            context=context,
            session=session,
        )
    )


async def _flush(session: AsyncSession) -> None:
    """刷新绑定写入并将唯一键冲突转为业务异常。

    Args: session。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        raise FieldKeyTaken("这个绑定槽已经绑过了") from error
