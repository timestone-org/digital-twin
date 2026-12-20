"""定时训练与工作流模板的服务端权限矩阵。"""

import uuid
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from contract.test_route_matrix import gate_two_requirement, iter_routes
from lib.errors.handlers import register_exception_handlers
from platform_server.apps.modeling.api import (
    modeling_schedules,
    modeling_templates,
)
from platform_server.apps.modeling.configuration_deps import (
    ConfigurationWriteContext,
)
from platform_server.apps.modeling.deps import WriteGate
from platform_server.apps.modeling.models.template import ModelingTemplate
from platform_server.apps.modeling.services import template_service
from platform_server.apps.modeling.services.pipeline_service import Actor


def test_schedule_and_template_workflow_routes_have_expected_permissions() -> (
    None
):
    """验证定时训练与模板工作流路由绑定预期权限。"""
    app = FastAPI()
    app.include_router(modeling_schedules.router)
    app.include_router(modeling_templates.router)
    expected = {
        (
            "/api/v1/platform/modeling-pipelines/{pipeline_id}/schedule",
            "GET",
        ): "modeling:view",
        (
            "/api/v1/platform/modeling-pipelines/{pipeline_id}/schedule",
            "PUT",
        ): "modeling:run",
        (
            "/api/v1/platform/modeling-templates/{template_id}:create-workflow",
            "POST",
        ): "modeling:manage",
        (
            "/api/v1/platform/modeling-templates/{template_id}",
            "DELETE",
        ): "modeling:manage",
    }
    found = {}
    for route in iter_routes(app):
        for method in route.methods or set():
            key = (route.path, method)
            if key in expected:
                found[key] = gate_two_requirement(route)
    assert found == {
        key: (frozenset({value}), "all") for key, value in expected.items()
    }


async def test_template_delete_returns_idempotent_success_or_reference_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模板删除满足幂等成功与引用冲突契约。Args: monkeypatch。"""
    available = ModelingTemplate(
        id=uuid.uuid4(), code="energy", name="能耗", version=1
    )
    referenced = ModelingTemplate(
        id=uuid.uuid4(), code="history", name="历史", version=1
    )
    delete = AsyncMock()
    monkeypatch.setattr(template_service.templates, "delete", delete)
    monkeypatch.setattr(
        template_service.templates,
        "lock",
        AsyncMock(side_effect=[available, None, referenced]),
    )
    monkeypatch.setattr(
        template_service.instances,
        "has_template_reference",
        AsyncMock(side_effect=[False, True]),
    )
    session = Mock(spec=AsyncSession)
    write = ConfigurationWriteContext(
        Mock(spec=WriteGate), Actor("tester", "测试员")
    )
    app = FastAPI()
    app.include_router(modeling_templates.router)
    register_exception_handlers(app)
    app.dependency_overrides[modeling_templates.get_session] = lambda: session
    app.dependency_overrides[modeling_templates.get_template_write] = (
        lambda: write
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        templates = modeling_templates.router.prefix
        removed = await client.delete(f"{templates}/{available.id}")
        repeated = await client.delete(f"{templates}/{available.id}")
        conflict = await client.delete(f"{templates}/{referenced.id}")

    assert removed.status_code == repeated.status_code == 204
    assert removed.content == repeated.content == b""
    assert conflict.status_code == 409
    assert conflict.json()["code"] == 41470
    delete.assert_awaited_once_with(session, available)
    session.add.assert_called_once()
