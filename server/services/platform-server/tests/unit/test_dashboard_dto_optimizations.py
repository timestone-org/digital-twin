"""验证大屏模板、导入复制、快照详情、模块目录与批量绑点 DTO 优化契约。"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.api import module_types
from platform_server.apps.dashboard.errors import (
    LayoutInvalid,
    ModuleTypeNotFound,
)
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardNode,
    DashboardProject,
    DashboardSnapshot,
    DashboardTemplate,
)
from platform_server.apps.dashboard.schemas import (
    DashboardOut,
    ModuleTypeDetailOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.schemas.batch_bindings import (
    BatchBindingApplyIn,
    BatchBindingTargetIn,
)
from platform_server.apps.dashboard.schemas.template import TemplateCreateIn
from platform_server.apps.dashboard.schemas.transfer import (
    DashboardExportIn,
    DashboardImportIn,
    DashboardImportOut,
    DuplicateDashboardIn,
    ExportBindingIn,
    ExportNodeIn,
)
from platform_server.apps.dashboard.services import (
    batch_binding_service,
    snapshot_service,
    template_service,
    transfer_service,
)
from platform_server.apps.dashboard.services import (
    state as state_service,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.point_catalog import (
    StaticPointCatalog,
)
from platform_server.apps.dashboard.services.state import DashboardState
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
)
from platform_server.container import Container
from unit.dashboard_sqlite import (
    CONTEXT,
    StatementLog,
    dashboard_sqlite_session,
    seed_binding,
    seed_dashboard,
    seed_node,
)


def _count_from(log: StatementLog, table_name: str) -> int:
    """统计已记录 SQL 中直接从指定表查询的次数。Args: log, table_name。"""
    marker = f"FROM platform.{table_name}"
    return sum(1 for sql in log.statements if marker in sql)


async def test_create_template_reuses_loaded_dashboard_and_payload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建模板复用已加载源大屏与导出文档而不二次查询或二次反序列化。

    Args: monkeypatch。
    """
    now = datetime(2026, 8, 14, 3, 4, 5, tzinfo=UTC)
    source = Dashboard(
        id=uuid7(),
        project_id=uuid7(),
        name="光伏总览",
        description="源屏",
        design_width=1920,
        design_height=1080,
        schema_version=1,
        row_version=1,
        theme_json={"mode": "dark"},
        chrome_json={},
    )
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=source.id,
        parent_id=None,
        client_key="header-1",
        module_type="header",
        x_px=0,
        y_px=0,
        width_px=1920,
        height_px=96,
        z_index=0,
        is_visible=True,
        config_json={},
    )
    added_templates: list[DashboardTemplate] = []

    def _capture_add(
        _session: AsyncSession, template: DashboardTemplate
    ) -> DashboardTemplate:
        """为新建模板填充测试主键与时间戳。Args: _session, template。"""
        template.id = uuid7()
        template.created_at = now
        template.updated_at = now
        added_templates.append(template)
        return template

    def _forbid_package_of(_template: DashboardTemplate) -> object:
        """禁止创建模板时再次反序列化 payload_json。Args: _template。"""
        raise AssertionError("create_template 不应重复调用 package_of")

    async def _forbid_require(*_args: object, **_kwargs: object) -> object:
        """禁止导出时重复查询源大屏。Args: _args, _kwargs。"""
        raise AssertionError("export_loaded_dashboard 不应重复查大屏")

    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        template_service, "require_dashboard", AsyncMock(return_value=source)
    )
    monkeypatch.setattr(transfer_service, "require_dashboard", _forbid_require)
    monkeypatch.setattr(
        transfer_service,
        "load_state",
        AsyncMock(return_value=DashboardState(nodes=[node], bindings=[])),
    )
    monkeypatch.setattr(
        template_service.thumbnail_crud, "get", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(template_service.template_crud, "add", _capture_add)
    monkeypatch.setattr(template_service, "package_of", _forbid_package_of)

    created = await template_service.create_template(
        session,
        payload=TemplateCreateIn(
            source_dashboard_id=source.id,
            name="光伏模板",
            description="模板说明",
            category="能源",
        ),
    )
    assert created.name == "光伏模板"
    assert created.payload.name == "光伏总览"
    assert len(created.payload.nodes) == 1
    assert len(added_templates) == 1
    assert added_templates[0].payload_json == template_service.package_json(
        created.payload
    )


async def test_duplicate_dashboard_reuses_source_returns_dashboard_out() -> (
    None
):
    """验证复制大屏仅查询源大屏一次并直接返回 DashboardOut 实例。"""
    async with dashboard_sqlite_session() as session:
        source = await seed_dashboard(session)
        node = await seed_node(session, source, client_key="scene-1")
        await seed_binding(session, node, index=0)
        source_id = source.id
        session.expunge_all()

        log = StatementLog()
        log.attach(session)
        copied = await transfer_service.duplicate_dashboard(
            session,
            dashboard_id=source_id,
            payload=DuplicateDashboardIn(),
            context=CONTEXT,
        )
        assert type(copied) is DashboardOut
        assert copied.id != source_id
        assert copied.name == "主屏 副本"
        assert copied.node_count == 1
        assert len(copied.nodes) == 1
        assert len(copied.nodes[0].bindings) == 1
        assert _count_from(log, "dashboards") == 1


async def test_import_dashboard_preserves_fields_and_unresolved_bindings() -> (
    None
):
    """验证导入大屏直接字段构造 DashboardImportOut 保留全部节点与告警字段。"""
    async with dashboard_sqlite_session() as session:
        project = DashboardProject(name="导入目标项目")
        session.add(project)
        await session.flush()
        missing_point = f"{uuid7()}:missing_point"

        imported = await transfer_service.import_dashboard(
            session,
            DashboardImportIn(
                project_id=project.id,
                payload=DashboardExportIn(
                    schema_version=1,
                    name="导入屏",
                    design_width=1920,
                    design_height=1080,
                    nodes=[
                        ExportNodeIn(
                            client_key="k1",
                            module_type="twin-view",
                            x=10,
                            y=20,
                            w=400,
                            h=300,
                            bindings=[
                                ExportBindingIn(
                                    field_key="anchorValues[0].value",
                                    source_kind="opcua",
                                    node_key=missing_point,
                                )
                            ],
                        )
                    ],
                ),
            ),
            context=CONTEXT,
        )
        assert isinstance(imported, DashboardImportOut)
        assert imported.name == "导入屏"
        assert imported.node_count == 1
        assert len(imported.nodes) == 1
        assert len(imported.unresolved_bindings) == 1
        assert imported.unresolved_bindings[0].node_key == missing_point


async def test_snapshot_detail_avoids_redundant_deepcopy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证只读查询快照详情直接复用文档对象且摘要字段完全一致。

    Args: monkeypatch。
    """
    now = datetime(2026, 8, 14, 6, 0, 0, tzinfo=UTC)
    doc: dict[str, Any] = {"name": "大屏A", "nodes": []}
    row = DashboardSnapshot(
        id=uuid7(),
        dashboard_id=uuid7(),
        row_version=3,
        schema_version=1,
        source_action="manual",
        label="快照3",
        created_by=uuid7(),
        node_count=0,
        binding_count=0,
        document_json=doc,
        created_at=now,
        updated_at=now,
    )

    def _forbid_deepcopy(_value: object) -> object:
        """禁止只读详情构造对快照文档执行深拷贝。Args: _value。"""
        raise AssertionError("get_snapshot 不应调用 deepcopy")

    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        snapshot_service, "require_dashboard", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        snapshot_service.snapshot_crud, "get", AsyncMock(return_value=row)
    )
    monkeypatch.setattr(snapshot_service, "deepcopy", _forbid_deepcopy)

    detail = await snapshot_service.get_snapshot(
        session, dashboard_id=row.dashboard_id, snapshot_id=row.id
    )
    assert detail.document_json["nodes"] is doc["nodes"]
    assert detail.id == row.id
    assert detail.row_version == 3
    assert detail.label == "快照3"


async def test_read_module_type_matches_every_catalog_module() -> None:
    """验证模块详情直接字段构造覆盖全部字段并与全量序列化结果等价。"""
    catalog = load_module_catalog()
    expected_fields = {
        "type",
        "display_name",
        "category",
        "description",
        "icon",
        "keywords",
        "default_size",
        "config_schema",
        "bindings",
        "chrome",
        "is_container",
        "region",
        "version",
        "config_presets",
        "default_config",
        "sub_editor",
        "content_keys",
    }
    assert set(ModuleTypeOut.model_fields) == expected_fields
    stub_container = cast(Container, SimpleNamespace(module_catalog=catalog))
    stub_viewer = cast(CallerContext, SimpleNamespace())
    for module in catalog.modules:
        response = await module_types.read_module_type(
            module.type,
            container=stub_container,
            _viewer=stub_viewer,
        )
        assert response.data is not None
        baseline = ModuleTypeDetailOut(
            **module.model_dump(),
            field_types=list(catalog.field_types),
            binding_data_types=list(catalog.binding_data_types),
            chrome_keys=list(catalog.chrome_keys),
        )
        assert response.data.model_dump(mode="json", by_alias=True) == (
            baseline.model_dump(mode="json", by_alias=True)
        )


async def test_read_module_type_rejects_unknown_type() -> None:
    """验证读取不存在的模块类型返回未找到异常。"""
    catalog = load_module_catalog()
    stub_container = cast(Container, SimpleNamespace(module_catalog=catalog))
    stub_viewer = cast(CallerContext, SimpleNamespace())
    with pytest.raises(ModuleTypeNotFound):
        await module_types.read_module_type(
            "nonexistent-module",
            container=stub_container,
            _viewer=stub_viewer,
        )


async def test_batch_binding_apply_skips_snapshot_build_on_validation_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批量绑点在规则校验失败前不提前构造整屏快照载荷。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(
            session, dashboard, module_type="twin-view", client_key="scene-1"
        )
        build_calls = 0
        original_build = state_service.build_snapshot_document

        def _counting_build(
            current: Dashboard, state: DashboardState
        ) -> dict[str, Any]:
            """统计快照文档构造调用次数。Args: current, state。"""
            nonlocal build_calls
            build_calls += 1
            return original_build(current, state)

        monkeypatch.setattr(
            state_service, "build_snapshot_document", _counting_build
        )
        point_key = f"{uuid7()}:p1"
        context = ValidationContext(
            catalog=load_module_catalog(),
            points=StaticPointCatalog({point_key}),
        )
        payload = BatchBindingApplyIn(
            expected_version=1,
            items=[
                BatchBindingTargetIn(
                    node_id=node.id,
                    field_key="nonexistentSlot",
                    source_kind="opcua",
                    node_key=point_key,
                )
            ],
        )
        with pytest.raises(LayoutInvalid):
            await batch_binding_service.apply_batch_bindings(
                session,
                dashboard_id=dashboard.id,
                payload=payload,
                context=context,
                caller_id=uuid7(),
            )
        assert build_calls == 0


async def test_batch_binding_apply_snapshots_pre_update_state_on_success() -> (
    None
):
    """验证批量绑点校验通过后记录修改前快照且仅在更新落库前捕获旧绑定值。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(
            session, dashboard, module_type="twin-view", client_key="scene-1"
        )
        await seed_binding(session, node, index=0)
        point_key = f"{uuid7()}:p1"
        context = ValidationContext(
            catalog=load_module_catalog(),
            points=StaticPointCatalog({point_key}),
        )
        payload = BatchBindingApplyIn(
            expected_version=1,
            overwrite=True,
            items=[
                BatchBindingTargetIn(
                    node_id=node.id,
                    field_key="anchorValues[0].value",
                    source_kind="opcua",
                    node_key=point_key,
                )
            ],
        )
        applied = await batch_binding_service.apply_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=payload,
            context=context,
            caller_id=uuid7(),
        )
        assert applied.saved_version == 2
        assert applied.updated_count == 1
        snaps = await snapshot_service.list_snapshots(
            session, dashboard_id=dashboard.id
        )
        assert len(snaps.items) == 1
        detail = await snapshot_service.get_snapshot(
            session, dashboard_id=dashboard.id, snapshot_id=snaps.items[0].id
        )
        snap_binding = detail.document_json["nodes"][0]["bindings"][0]
        assert snap_binding["source_kind"] == "static"
        assert snap_binding["static_value_json"] == 1
