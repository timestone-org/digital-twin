"""验证 8 个资源级 POST 端点的幂等作用域均绑定路径资源 UUID（BUG-077）。"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

from fastapi import Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.collect.api import collect_points
from platform_server.apps.collect.schemas import WriteIn
from platform_server.apps.dashboard.api import (
    dashboard_bindings,
    dashboard_nodes,
    dashboard_share,
    dashboard_templates,
    dashboard_transfer,
    project_themes,
)


class _RecordingWrite:
    """捕获 endpoint 名称并返回一个占位模型实例，不触发真实 DB/总线 IO。"""

    def __init__(self, result: object) -> None:
        self.endpoints: list[str] = []
        self._result = result
        self.bus = object()
        self.audit_actor = object()
        self.validation = object()

    async def run_once(
        self,
        *,
        endpoint: str,
        model: type[BaseModel],
        action: Callable[[], Awaitable[Any]],
    ) -> Any:
        del model, action
        self.endpoints.append(endpoint)
        return self._result


async def test_collect_point_write_scopes_idempotency_by_point_id() -> None:
    """BUG-077: 点位写值幂等键必须按 point_id 隔离，避免跨点位吞写。"""
    session = cast(AsyncSession, object())
    first_id, second_id = uuid4(), uuid4()
    write_point = _RecordingWrite(SimpleNamespace(id=uuid4()))
    await collect_points._write_once(
        session, first_id, WriteIn(value=1), cast(Any, write_point)
    )
    await collect_points._write_once(
        session, second_id, WriteIn(value=2), cast(Any, write_point)
    )
    assert write_point.endpoints == [
        f"write_collect_point:{first_id}",
        f"write_collect_point:{second_id}",
    ]


async def test_dashboard_post_endpoints_scope_idempotency_by_resource_id() -> (
    None
):
    """BUG-077: 大屏 7 个资源级 POST 端点均把路径资源 UUID 纳入幂等作用域。"""
    session = cast(AsyncSession, object())
    first_id, second_id = uuid4(), uuid4()
    stub_result = SimpleNamespace(id=uuid4())

    share_write = _RecordingWrite(stub_result)
    await dashboard_share.publish_dashboard(
        first_id, session, cast(Any, share_write)
    )
    await dashboard_share.unpublish_dashboard(
        second_id, session, cast(Any, share_write)
    )

    node_write = _RecordingWrite(stub_result)
    await dashboard_nodes.create_node(
        first_id,
        cast(Any, object()),
        session,
        Response(),
        cast(Any, node_write),
    )

    binding_write = _RecordingWrite(stub_result)
    await dashboard_bindings.create_binding(
        first_id,
        cast(Any, object()),
        session,
        Response(),
        cast(Any, binding_write),
    )

    copy_write = _RecordingWrite(stub_result)
    await dashboard_transfer.duplicate_dashboard(
        first_id,
        cast(Any, object()),
        session,
        Response(),
        cast(Any, copy_write),
    )

    theme_write = _RecordingWrite(stub_result)
    await project_themes.create_theme(
        first_id,
        cast(Any, object()),
        session,
        cast(Any, theme_write),
    )

    template_write = _RecordingWrite(stub_result)
    await dashboard_templates.instantiate_template(
        first_id,
        cast(Any, object()),
        session,
        Response(),
        cast(Any, template_write),
    )

    observed: list[tuple[list[str], str, UUID]] = [
        (share_write.endpoints[:1], "publish_dashboard", first_id),
        (share_write.endpoints[1:], "unpublish_dashboard", second_id),
        (node_write.endpoints, "create_dashboard_node", first_id),
        (binding_write.endpoints, "create_dashboard_binding", first_id),
        (copy_write.endpoints, "duplicate_dashboard", first_id),
        (theme_write.endpoints, "create_project_theme", first_id),
        (template_write.endpoints, "instantiate_dashboard_template", first_id),
    ]
    for endpoints, prefix, target in observed:
        assert endpoints == [f"{prefix}:{target}"]
