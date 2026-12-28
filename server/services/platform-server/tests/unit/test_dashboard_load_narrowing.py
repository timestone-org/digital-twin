"""验证大屏单节点与只读查询缩窄、容器子节点绑定校验及 3D 零冗余拷贝契约。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import NotFound, ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.collect.services.snapshot_source import PointReading
from platform_server.apps.collect.services.state_source import SourceRuntime
from platform_server.apps.dashboard.crud import node_crud
from platform_server.apps.dashboard.errors import LayoutInvalid
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas import (
    BindingCreateIn,
    BindingUpdateIn,
    NodeCreateIn,
)
from platform_server.apps.dashboard.schemas.authoring_ops import (
    ArrangeNodesIn,
    CloneNodesIn,
    MutateConfigRowsIn,
)
from platform_server.apps.dashboard.schemas.batch_bindings import DataQualityIn
from platform_server.apps.dashboard.schemas.p2_runtime import LiveRuntimeIn
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dAlignGroupIn,
    Twin2dAlignIn,
    Twin2dPipeIn,
    Twin2dStyleManageIn,
)
from platform_server.apps.dashboard.schemas.twin3d_ops import (
    Twin3dInspectIn,
    Twin3dOpIn,
    Twin3dOpsIn,
)
from platform_server.apps.dashboard.services import (
    arrange_service,
    binding_service,
    config_row_service,
    data_quality_service,
    live_runtime_service,
    node_clone_service,
    node_service,
    snapshot_service,
    twin2d_layout_service,
    twin2d_pipe_service,
    twin2d_style_service,
    twin3d_service,
)
from platform_server.apps.dashboard.services import state as state_service
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.point_catalog import (
    StaticPointCatalog,
)
from platform_server.apps.dashboard.services.state import DashboardState
from platform_server.apps.dashboard.services.validation import ValidationContext
from unit.dashboard_sqlite import (
    CONTEXT,
    StatementLog,
    dashboard_sqlite_session,
    seed_binding,
    seed_dashboard,
    seed_node,
)


class _EmptySnapshots:
    """返回空实时点位读数的测试桩。"""

    async def read(self, _node_keys: Sequence[str]) -> dict[str, PointReading]:
        """返回空读数映射。Args: _node_keys。"""
        return {}


class _EmptyStates:
    """返回空数据源在线状态的测试桩。"""

    async def read(
        self, _source_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, SourceRuntime]:
        """返回空运行态映射。Args: _source_ids。"""
        return {}


def _count_from(log: StatementLog, table_name: str) -> int:
    """统计已记录 SQL 中查询指定表的次数。Args: log, table_name。"""
    marker = f"FROM platform.{table_name}"
    return sum(1 for sql in log.statements if marker in sql)


def _twin2d_config() -> dict[str, Any]:
    """构造同时支持图元对齐、样式治理与管道布线的 2D 测试配置。"""
    rel_l = {"kind": "rel", "x": 0.0, "y": 0.5}
    rel_r = {"kind": "rel", "x": 1.0, "y": 0.5}
    ports = [
        {"id": "left", "side": "left", "at": rel_l},
        {"id": "right", "side": "right", "at": rel_r},
    ]
    p_a = {
        "id": "p_a",
        "kind": "txt",
        "at": {"kind": "abs", "left": 10, "top": 12},
        "size": {"w": 60, "h": 18},
        "src": {"kind": "lit", "text": "A"},
    }
    p_b = {
        "id": "p_b",
        "kind": "txt",
        "at": {"kind": "abs", "left": 28, "top": 40},
        "size": {"w": 60, "h": 18},
        "src": {"kind": "lit", "text": "B"},
    }
    style = {
        "id": "card_s",
        "name": "标准卡",
        "size": {"w": 160, "h": 110},
        "ports": ports,
        "prims": [p_a, p_b],
    }
    eq1 = {"id": "e1", "label": "E1", "styleId": "card_s", "x": 100, "y": 200}
    eq2 = {"id": "e2", "label": "E2", "styleId": "card_s", "x": 500, "y": 200}
    edge = {
        "id": "pipe_1",
        "styleId": "pipe_default",
        "route": "ortho",
        "from": {"nodeId": "e1", "portId": "right"},
        "to": {"nodeId": "e2", "portId": "left"},
        "waypoints": [{"x": 300, "y": 120}],
    }
    scene = {
        "version": 1,
        "canvas": {"width": 1600, "height": 900},
        "styles": [style],
        "nodes": [eq1, eq2],
        "edges": [edge],
    }
    return {"twin2d": scene}


def _twin3d_config() -> dict[str, Any]:
    """构造含部件、锚点、变量与动画的 3D 测试配置。"""
    anim = {"enabled": True, "controls": [{"clip": "spin", "name": "旋转"}]}
    eff = {
        "enabled": True,
        "effectId": "eff-1",
        "variables": [{"key": "heat", "label": "热负荷"}],
    }
    model = {"asset": "/oss/models/demo", "animations": anim, "effect": eff}
    anchors = [{"id": "anc-1", "name": "入口"}, {"id": "anc-2", "name": "出口"}]
    parts = [{"id": "part-1", "name": "主机"}]
    return {"twin": {"model": model, "parts": parts, "anchors": anchors}}


def _align_in(node_id: uuid.UUID, version: int | None = None) -> Twin2dAlignIn:
    """构造 2D 图元左对齐请求载荷。Args: node_id, version。"""
    group = Twin2dAlignGroupIn(
        group_id="g1", axis="left", prim_ids=["p_a", "p_b"]
    )
    return Twin2dAlignIn(
        node_id=node_id,
        scope="style",
        style_id="card_s",
        dry_run=version is None,
        expected_version=version,
        groups=[group],
    )


def _style_clone_in(
    node_id: uuid.UUID, version: int | None = None
) -> Twin2dStyleManageIn:
    """构造 2D 样式克隆请求载荷。Args: node_id, version。"""
    return Twin2dStyleManageIn(
        node_id=node_id,
        action="clone",
        source_style_id="card_s",
        new_style_id="card_s2",
        dry_run=version is None,
        expected_version=version,
    )


async def _seed_authoring_fixture(
    session: AsyncSession,
) -> tuple[Dashboard, DashboardNode, DashboardNode, DashboardNode]:
    """在会话中创建包含 2D 节点与两张信息卡片的大屏夹具。Args: session。"""
    dashboard = await seed_dashboard(session)
    node_2d = await seed_node(session, dashboard, module_type="twin-2d-view")
    node_2d.config_json = _twin2d_config()
    card_a = await seed_node(session, dashboard, module_type="info-card")
    card_a.x_px, card_a.y_px = 10, 20
    card_a.config_json = {
        "__cardStyle": {"radius": 8},
        "items": [{"label": "A"}, {"label": "B"}],
    }
    card_b = await seed_node(session, dashboard, module_type="info-card")
    card_b.x_px, card_b.y_px = 50, 80
    card_b.config_json = {}
    await session.flush()
    return dashboard, node_2d, card_a, card_b


async def _forbid_load_state(*_args: object, **_kwargs: object) -> object:
    """禁止在已缩窄路径中回退调用整屏 load_state。Args: _args, _kwargs。"""
    raise AssertionError("该路径不应调用整屏 load_state")


async def test_node_crud_get_in_dashboard_and_filtered_order() -> None:
    """验证单节点按大屏查询与按集合过滤查询保持确定排序并安全处理空集。"""
    async with dashboard_sqlite_session() as session:
        dash_a = await seed_dashboard(session)
        dash_b = await seed_dashboard(session)
        container = await seed_node(session, dash_a, module_type="container")
        child = await seed_node(
            session, dash_a, module_type="info-card", parent_id=container.id
        )
        root_hi = await seed_node(session, dash_a, module_type="info-card")
        root_hi.z_index = 10
        root_lo = await seed_node(session, dash_a, module_type="info-card")
        root_lo.z_index = 1
        other = await seed_node(session, dash_b, module_type="info-card")
        await session.flush()

        hit = await node_crud.get_in_dashboard(session, dash_a.id, root_lo.id)
        assert hit is not None
        assert hit.id == root_lo.id
        assert (
            await node_crud.get_in_dashboard(session, dash_a.id, other.id)
            is None
        )

        log = StatementLog()
        log.attach(session)
        assert (
            await node_crud.list_by_dashboard(session, dash_a.id, node_ids=[])
            == []
        )
        assert len(log.statements) == 0

        ids = [child.id, root_hi.id, root_lo.id, root_hi.id]
        ordered = await node_crud.list_by_dashboard(
            session, dash_a.id, node_ids=ids
        )
        assert [node.id for node in ordered] == [
            root_lo.id,
            root_hi.id,
            child.id,
        ]


async def test_node_service_get_and_create_avoid_full_state_scan(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单节点读取仅查自身绑定且创建节点不扫描任何绑定表记录。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        container = await seed_node(session, dashboard, module_type="container")
        sibling = await seed_node(session, dashboard, module_type="twin-view")
        await seed_binding(session, sibling, index=0)
        target = await seed_node(
            session, dashboard, module_type="twin-view", parent_id=container.id
        )
        await seed_binding(session, target, index=0)
        session.expunge_all()

        monkeypatch.setattr(node_service, "load_state", _forbid_load_state)
        log = StatementLog()
        log.attach(session)
        got = await node_service.get_node(session, target.id)
        assert got.id == target.id
        assert len(got.bindings) == 1
        assert _count_from(log, "dashboard_bindings") == 1

        create_log = StatementLog()
        create_log.attach(session)
        payload = NodeCreateIn(
            parent_id=container.id,
            client_key="child-created",
            module_type="info-card",
            x=0,
            y=0,
            w=200,
            h=120,
        )
        created = await node_service.create_node(
            session, dashboard_id=dashboard.id, payload=payload, context=CONTEXT
        )
        assert created.parent_id == container.id
        assert _count_from(create_log, "dashboard_bindings") == 0


async def test_container_child_binding_create_update_delete_narrowed() -> None:
    """验证容器子节点建改删绑定不误报 parent_not_found 且仅查自身绑定。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        container = await seed_node(session, dashboard, module_type="container")
        other = await seed_node(session, dashboard, module_type="twin-view")
        await seed_binding(session, other, index=0)
        child = await seed_node(
            session, dashboard, module_type="info-feed", parent_id=container.id
        )
        point_key = f"{uuid7()}:temp"
        validation = ValidationContext(
            catalog=load_module_catalog(),
            points=StaticPointCatalog({point_key}),
        )

        p0 = BindingCreateIn(
            field_key="feedValues[0].text",
            source_kind="opcua",
            node_key=point_key,
        )
        p1 = BindingCreateIn(
            field_key="feedValues[1].text",
            source_kind="static",
            static_value_json="v2",
        )
        first = await binding_service.create_binding(
            session, node_id=child.id, payload=p0, context=validation
        )
        second = await binding_service.create_binding(
            session, node_id=child.id, payload=p1, context=validation
        )
        patch = BindingUpdateIn.model_validate(
            {"source_kind": "static", "static_value_json": "v1"}
        )
        updated = await binding_service.update_binding(
            session, binding_id=first.id, payload=patch, context=validation
        )
        assert updated.source_kind == "static"
        assert updated.node_key is None

        with pytest.raises(LayoutInvalid) as gap_exc:
            await binding_service.delete_binding(
                session, binding_id=first.id, context=validation
            )
        assert gap_exc.value.details[0].code == "array_index_gap"
        await binding_service.delete_binding(
            session, binding_id=second.id, context=validation
        )


async def test_twin3d_inspect_zero_deepcopy_and_no_config_mutation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 3D 只读查询零深拷贝、不调用 load_state 且不污染节点配置。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dash = await seed_dashboard(session)
        empty_node = await seed_node(session, dash, module_type="twin-view")
        empty_node.config_json = {}
        rich_node = await seed_node(session, dash, module_type="twin-view")
        rich_node.config_json = _twin3d_config()
        other_node = await seed_node(session, dash, module_type="info-card")
        await session.flush()

        def _forbid_deepcopy(_value: object) -> object:
            """禁止只读查询路径执行 deepcopy。Args: _value。"""
            raise AssertionError("inspect_twin3d 不应调用 deepcopy")

        monkeypatch.setattr(twin3d_service, "load_state", _forbid_load_state)
        monkeypatch.setattr(twin3d_service, "deepcopy", _forbid_deepcopy)

        async def _inspect(payload: Twin3dInspectIn) -> Any:
            """执行单次 3D 只读检查。Args: payload。"""
            return await twin3d_service.inspect_twin3d(
                session, dashboard_id=dash.id, payload=payload
            )

        empty_out = await _inspect(Twin3dInspectIn(node_id=empty_node.id))
        assert empty_out.section_counts["parts"] == 0
        assert empty_out.section_counts["variables"] == 0
        assert empty_out.section_counts["animations"] == 0
        assert empty_node.config_json == {}

        singleton = await _inspect(
            Twin3dInspectIn(node_id=rich_node.id, section="model")
        )
        assert isinstance(singleton.detail, dict)
        entity = await _inspect(
            Twin3dInspectIn(
                node_id=rich_node.id, section="parts", entity_id="part-1"
            )
        )
        assert entity.detail == {"id": "part-1", "name": "主机"}

        with pytest.raises(NotFound):
            await _inspect(Twin3dInspectIn(node_id=uuid7()))
        with pytest.raises(ValidationFailed):
            await _inspect(Twin3dInspectIn(node_id=other_node.id))


async def test_twin3d_ops_single_deepcopy_dry_run_narrowing_and_remap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 3D 局部编辑预演缩窄查询、仅一次整配置深拷贝且准确迁移绑定。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dash = await seed_dashboard(session)
        node = await seed_node(session, dash, module_type="twin-view")
        node.config_json = _twin3d_config()
        await seed_binding(session, node, index=0)
        await seed_binding(session, node, index=1)
        await session.flush()

        original_deepcopy = twin3d_service.deepcopy
        deepcopy_calls = 0

        def _counting_deepcopy(value: Any) -> Any:
            """统计 twin3d_service 中的深拷贝调用次数。Args: value。"""
            nonlocal deepcopy_calls
            deepcopy_calls += 1
            return original_deepcopy(value)

        monkeypatch.setattr(twin3d_service, "deepcopy", _counting_deepcopy)
        monkeypatch.setattr(twin3d_service, "load_state", _forbid_load_state)

        before_snapshot = original_deepcopy(node.config_json)
        op = Twin3dOpIn(
            section="anchors",
            action="reorder_entities",
            ordered_ids=["anc-2", "anc-1"],
        )
        payload = Twin3dOpsIn(
            node_id=node.id,
            expected_version=dash.row_version,
            is_dry_run=True,
            ops=[op],
        )
        dry_out = await twin3d_service.apply_twin3d_ops(
            session,
            dashboard_id=dash.id,
            payload=payload,
            context=CONTEXT,
            caller_id=uuid7(),
        )
        assert dry_out.is_dry_run is True
        assert deepcopy_calls == 1
        assert len(dry_out.binding_remaps) == 2
        assert node.config_json == before_snapshot


async def test_twin2d_and_authoring_dry_run_narrowing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 2D 与创作只读/预演路径均不调 load_state 且保留校验错误。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dash, node_2d, card_a, card_b = await _seed_authoring_fixture(session)
        session.add(
            DashboardBinding(
                id=uuid7(),
                node_id=card_a.id,
                field_key="cardValues[0].value",
                source_kind="static",
                static_value_json=10,
            )
        )
        await session.flush()

        for mod in (
            twin2d_layout_service,
            twin2d_style_service,
            twin2d_pipe_service,
            config_row_service,
            arrange_service,
            node_clone_service,
        ):
            monkeypatch.setattr(mod, "load_state", _forbid_load_state)

        cat = load_module_catalog()
        align_out = await twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dash.id,
            payload=_align_in(node_2d.id),
            caller_id=None,
        )
        assert align_out.is_dry_run is True
        assert align_out.changed_count == 1

        exp_in = Twin2dStyleManageIn(node_id=node_2d.id, action="export")
        export_out = await twin2d_style_service.manage_twin2d_styles(
            session, dashboard_id=dash.id, payload=exp_in, caller_id=None
        )
        assert export_out.affected_style_ids == ["card_s"]

        clone_style_out = await twin2d_style_service.manage_twin2d_styles(
            session,
            dashboard_id=dash.id,
            payload=_style_clone_in(node_2d.id),
            caller_id=None,
        )
        assert clone_style_out.is_dry_run is True

        for pipe_in in (
            Twin2dPipeIn(node_id=node_2d.id, action="inspect"),
            Twin2dPipeIn(node_id=node_2d.id, action="reroute", dry_run=True),
        ):
            pipe_out = await twin2d_pipe_service.manage_twin2d_pipes(
                session, dashboard_id=dash.id, payload=pipe_in, caller_id=None
            )
            assert pipe_out.is_dry_run is True

        rm_in = MutateConfigRowsIn(
            node_id=card_a.id,
            field_key="items",
            action="remove",
            remove_index=0,
            dry_run=True,
        )
        row_dry = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dash.id,
            payload=rm_in,
            catalog=cat,
            caller_id=None,
        )
        assert row_dry.is_dry_run is True
        assert row_dry.is_requires_confirmation is True
        assert len(row_dry.affected_bindings) == 1

        miss_row = MutateConfigRowsIn(
            node_id=uuid7(), field_key="items", action="add", dry_run=True
        )
        with pytest.raises(ValidationFailed):
            await config_row_service.mutate_config_rows(
                session,
                dashboard_id=dash.id,
                payload=miss_row,
                catalog=cat,
                caller_id=None,
            )

        arr_in = ArrangeNodesIn(
            operation="align_left",
            node_ids=[card_a.id, card_b.id],
            dry_run=True,
        )
        arr_out = await arrange_service.arrange_nodes(
            session, dashboard_id=dash.id, payload=arr_in, caller_id=None
        )
        assert arr_out.is_dry_run is True
        assert arr_out.changed_count == 1

        clone_in = CloneNodesIn(
            mode="style_only",
            source_node_ids=[card_a.id],
            target_node_ids=[card_b.id],
            dry_run=True,
        )
        clone_dry = await node_clone_service.clone_nodes(
            session,
            dashboard_id=dash.id,
            payload=clone_in,
            catalog=cat,
            caller_id=None,
        )
        assert clone_dry.is_dry_run is True
        assert clone_dry.updated_target_ids == [card_b.id]
        assert "__cardStyle" in clone_dry.copied_style_keys

        miss_clone = CloneNodesIn(
            mode="style_only",
            source_node_ids=[card_a.id],
            target_node_ids=[uuid7()],
            dry_run=True,
        )
        with pytest.raises(ValidationFailed) as miss_exc:
            await node_clone_service.clone_nodes(
                session,
                dashboard_id=dash.id,
                payload=miss_clone,
                catalog=cat,
                caller_id=None,
            )
        assert miss_exc.value.details[0].code == "unknown_node_id"


async def test_six_services_record_single_pre_mutation_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 6 个写服务省略冗余参数后仍各自仅构造一次修改前快照。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dash, node_2d, card_a, card_b = await _seed_authoring_fixture(session)
        build_calls = 0
        original_build = state_service.build_snapshot_document

        def _counting_build(
            current: Dashboard, state: DashboardState
        ) -> dict[str, Any]:
            """统计底层快照文档构造次数。Args: current, state。"""
            nonlocal build_calls
            build_calls += 1
            return original_build(current, state)

        monkeypatch.setattr(
            state_service, "build_snapshot_document", _counting_build
        )
        cat = load_module_catalog()
        uid = uuid7()

        arr_w = ArrangeNodesIn(
            operation="align_left",
            node_ids=[card_a.id, card_b.id],
            expected_version=dash.row_version,
        )
        await arrange_service.arrange_nodes(
            session, dashboard_id=dash.id, payload=arr_w, caller_id=uid
        )
        style_w = CloneNodesIn(
            mode="style_only",
            source_node_ids=[card_a.id],
            target_node_ids=[card_b.id],
            expected_version=dash.row_version,
        )
        await node_clone_service.clone_nodes(
            session,
            dashboard_id=dash.id,
            payload=style_w,
            catalog=cat,
            caller_id=uid,
        )
        node_w = CloneNodesIn(
            mode="with_bindings",
            source_node_ids=[card_a.id],
            expected_version=dash.row_version,
        )
        await node_clone_service.clone_nodes(
            session,
            dashboard_id=dash.id,
            payload=node_w,
            catalog=cat,
            caller_id=uid,
        )
        miss_w = MutateConfigRowsIn(
            node_id=uuid7(),
            field_key="items",
            action="add",
            expected_version=dash.row_version,
        )
        with pytest.raises(ValidationFailed):
            await config_row_service.mutate_config_rows(
                session,
                dashboard_id=dash.id,
                payload=miss_w,
                catalog=cat,
                caller_id=uid,
            )
        add_w = MutateConfigRowsIn(
            node_id=card_a.id,
            field_key="items",
            action="add",
            values={"label": "C"},
            expected_version=dash.row_version,
        )
        await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dash.id,
            payload=add_w,
            catalog=cat,
            caller_id=uid,
        )
        await twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dash.id,
            payload=_align_in(node_2d.id, dash.row_version),
            caller_id=uid,
        )
        await twin2d_style_service.manage_twin2d_styles(
            session,
            dashboard_id=dash.id,
            payload=_style_clone_in(node_2d.id, dash.row_version),
            caller_id=uid,
        )
        pipe_w = Twin2dPipeIn(
            node_id=node_2d.id,
            action="reroute",
            expected_version=dash.row_version,
        )
        await twin2d_pipe_service.manage_twin2d_pipes(
            session, dashboard_id=dash.id, payload=pipe_w, caller_id=uid
        )

        assert build_calls == 7
        snaps = await snapshot_service.list_snapshots(
            session, dashboard_id=dash.id
        )
        assert len(snaps.items) == 7
        first_snap = await snapshot_service.get_snapshot(
            session, dashboard_id=dash.id, snapshot_id=snaps.items[-1].id
        )
        snap_b = next(
            item
            for item in first_snap.document_json["nodes"]
            if item["id"] == str(card_b.id)
        )
        assert snap_b["x_px"] == 50


async def test_data_quality_and_live_runtime_narrow_filters_and_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据质检与实时运行态过滤缩窄、确定排序及未命中/空集行为。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dash = await seed_dashboard(session)
        node_hi = await seed_node(session, dash, module_type="twin-view")
        node_hi.z_index = 20
        await seed_binding(session, node_hi, index=0)
        node_lo = await seed_node(session, dash, module_type="twin-view")
        node_lo.z_index = 5
        await seed_binding(session, node_lo, index=0)
        node_other = await seed_node(session, dash, module_type="twin-view")
        await seed_binding(session, node_other, index=0)
        await session.flush()

        async def _run_dq(node_id: uuid.UUID | None) -> Any:
            """执行单次数据质检查询。Args: node_id。"""
            return await data_quality_service.inspect_data_quality(
                session,
                dashboard_id=dash.id,
                payload=DataQualityIn(node_id=node_id),
                history_source=None,
                permissions=frozenset(),
            )

        async def _run_lr(node_ids: list[uuid.UUID] | None) -> Any:
            """执行单次实时运行态检查。Args: node_ids。"""
            return await live_runtime_service.inspect_live_runtime(
                session,
                dashboard_id=dash.id,
                payload=LiveRuntimeIn(node_ids=node_ids),
                snapshots=_EmptySnapshots(),
                states=_EmptyStates(),
                permissions=frozenset(),
            )

        orig_dq = data_quality_service.load_state
        orig_lr = live_runtime_service.load_state
        monkeypatch.setattr(
            data_quality_service, "load_state", _forbid_load_state
        )
        monkeypatch.setattr(
            live_runtime_service, "load_state", _forbid_load_state
        )

        dq_hit = await _run_dq(node_lo.id)
        assert [item.node_id for item in dq_hit.items] == [node_lo.id]

        miss_log = StatementLog()
        miss_log.attach(session)
        dq_miss = await _run_dq(uuid7())
        assert dq_miss.items == []
        assert _count_from(miss_log, "dashboard_bindings") == 0

        lr_sub = await _run_lr([node_hi.id, node_lo.id])
        assert [item.node_id for item in lr_sub.items] == [
            node_lo.id,
            node_hi.id,
        ]

        lr_miss_log = StatementLog()
        lr_miss_log.attach(session)
        lr_miss = await _run_lr([uuid7()])
        assert lr_miss.items == []
        assert _count_from(lr_miss_log, "dashboard_bindings") == 0

        monkeypatch.setattr(data_quality_service, "load_state", orig_dq)
        monkeypatch.setattr(live_runtime_service, "load_state", orig_lr)
        assert len((await _run_dq(None)).items) == 3
        assert len((await _run_lr([])).items) == 3
