"""验证 R25c 抽取的 JSON、2D 场景、局部编辑、候选预检与行锁共享辅助契约。"""

from __future__ import annotations

import json
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import Select, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import RowLockMode
from lib.errors import ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.dashboard import services as dashboard_services_pkg
from platform_server.apps.dashboard.crud import project_crud
from platform_server.apps.dashboard.errors import (
    ProjectNotFound,
    VersionConflict,
)
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
    DashboardSnapshot,
)
from platform_server.apps.dashboard.schemas.node_edits import (
    EditBatch,
    Geometry,
    NodeEdit,
)
from platform_server.apps.dashboard.schemas.snapshot import CandidateCheckIn
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dAlignGroupIn,
    Twin2dAlignIn,
    Twin2dPipeIn,
    Twin2dStyleManageIn,
)
from platform_server.apps.dashboard.services import (
    _twin2d_helpers,
    candidate_check,
    dashboard_service,
    node_edits,
    theme_service,
    twin2d_layout_service,
    twin2d_pipe_service,
    twin2d_style_service,
)
from platform_server.apps.dashboard.services import (
    state as state_service,
)
from platform_server.apps.dashboard.services._json_helpers import dict_items
from platform_server.apps.dashboard.services.drafts import same_compute_payload
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import DashboardState
from unit.dashboard_sqlite import (
    CONTEXT,
    dashboard_sqlite_session,
    seed_dashboard,
    seed_node,
)


class _SqlstateError(Exception):
    """模拟携带 PostgreSQL SQLSTATE 属性的驱动层异常。"""

    def __init__(self, sqlstate: str) -> None:
        """记录用于锁超时识别的 SQLSTATE 码。Args: sqlstate。"""
        super().__init__(sqlstate)
        self.sqlstate = sqlstate


def _sample_twin2d_scene() -> dict[str, Any]:
    """构造包含共享样式、两台设备及端口的 2D 孪生场景文档。"""
    return {
        "version": 1,
        "styles": [
            {
                "id": "card_base",
                "name": "基础卡",
                "size": {"w": 180, "h": 120},
                "slots": [{"key": "pressure", "label": "压力"}],
                "ports": [
                    {"id": "out", "side": "right", "offset": 0.5},
                    {"id": "in", "side": "left", "offset": 0.5},
                ],
                "prims": [
                    {
                        "id": "p_a",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 10, "top": 12},
                        "size": {"w": 50, "h": 18},
                        "src": {"kind": "slot", "slot": "pressure"},
                    },
                    {
                        "id": "p_b",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 80, "top": 24},
                        "size": {"w": 50, "h": 18},
                        "src": {"kind": "lit", "text": "MPa"},
                    },
                ],
            }
        ],
        "nodes": [
            {
                "id": "unit_1",
                "label": "1号机组",
                "styleId": "card_base",
                "x": 40,
                "y": 60,
            },
            {
                "id": "unit_2",
                "label": "2号机组",
                "styleId": "card_base",
                "x": 320,
                "y": 60,
            },
        ],
        "edges": [],
    }


def test_dict_items_filters_non_list_and_non_dict_entries() -> None:
    """验证 dict_items 对非列表输入返回空列表且仅保留列表中的字典项。"""
    for raw in (None, {}, "text", 42, True, ({"id": "tuple"},)):
        assert dict_items(raw) == []
    first = {"id": "first"}
    second = {"id": "second"}
    filtered = dict_items([first, "bad", 1, None, [], second])
    assert filtered == [first, second]
    assert filtered[0] is first
    assert filtered[1] is second


def test_internal_helpers_not_exported_and_style_reexport_kept() -> None:
    """验证内部辅助模块未进入公开包清单且样式服务兼容重导出保持一致。"""
    exported = set(dashboard_services_pkg.__all__)
    assert "_json_helpers" not in exported
    assert "_twin2d_helpers" not in exported
    assert (
        twin2d_layout_service.manage_twin2d_styles
        is twin2d_style_service.manage_twin2d_styles
    )


async def test_twin2d_shared_loader_preserves_service_error_contracts() -> None:
    """验证三个 2D 入口共用节点校验后保持各自错误码与文案契约。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        header_node = await seed_node(session, dashboard, module_type="header")
        empty_twin = await seed_node(
            session, dashboard, module_type="twin-2d-view"
        )
        missing_id = uuid7()

        for node_id, expected_code, expected_msg in (
            (missing_id, "unknown_node_id", "目标节点不在当前大屏内"),
            (
                header_node.id,
                "unsupported_module",
                "仅 twin-2d-view 节点支持此操作",
            ),
            (
                empty_twin.id,
                "missing_twin2d",
                "当前节点缺少 twin2d 配置文档",
            ),
        ):
            with pytest.raises(ValidationFailed) as align_error:
                await twin2d_layout_service.align_twin2d_prims(
                    session,
                    dashboard_id=dashboard.id,
                    payload=Twin2dAlignIn(
                        node_id=node_id,
                        scope="style",
                        style_id="card_base",
                        groups=[
                            Twin2dAlignGroupIn(
                                group_id="g1",
                                axis="top",
                                prim_ids=["p_a", "p_b"],
                            )
                        ],
                        dry_run=True,
                    ),
                    caller_id=None,
                )
            assert align_error.value.details[0].code == expected_code
            assert align_error.value.details[0].message == expected_msg

        for node_id, expected_code, expected_msg in (
            (missing_id, "unknown_node_id", "目标节点不在当前大屏内"),
            (
                header_node.id,
                "unsupported_module",
                "仅 twin-2d-view 节点支持样式治理",
            ),
            (empty_twin.id, "missing_twin2d", "节点缺少 twin2d 配置"),
        ):
            with pytest.raises(ValidationFailed) as style_error:
                await twin2d_style_service.manage_twin2d_styles(
                    session,
                    dashboard_id=dashboard.id,
                    payload=Twin2dStyleManageIn(
                        node_id=node_id, action="export"
                    ),
                    caller_id=None,
                )
            assert style_error.value.details[0].code == expected_code
            assert style_error.value.details[0].message == expected_msg

        for node_id, expected_code, expected_msg in (
            (missing_id, "unknown_node_id", "目标节点不在当前大屏内"),
            (
                header_node.id,
                "unsupported_module",
                "仅 twin-2d-view 节点支持管道布线",
            ),
            (empty_twin.id, "missing_twin2d", "节点缺少 twin2d 配置文档"),
        ):
            with pytest.raises(ValidationFailed) as pipe_error:
                await twin2d_pipe_service.manage_twin2d_pipes(
                    session,
                    dashboard_id=dashboard.id,
                    payload=Twin2dPipeIn(node_id=node_id, action="inspect"),
                    caller_id=None,
                )
            assert pipe_error.value.details[0].code == expected_code
            assert pipe_error.value.details[0].message == expected_msg


async def test_load_and_persist_twin2d_scene_narrowing_and_snapshot_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证共享加载的只读缩窄、版本校验以及落库先记快照再写配置与回调顺序。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(session, dashboard, module_type="twin-2d-view")
        node.config_json = {"twin2d": _sample_twin2d_scene()}
        await session.flush()

        async def _forbid_call(*_args: object, **_kwargs: object) -> object:
            """断言只读路径不触发加锁或整屏状态加载。Args: _args, _kwargs。"""
            raise AssertionError("只读加载不应触发加锁或全量状态加载")

        errors = _twin2d_helpers.Twin2dSceneErrors(
            fail=lambda _field, _code, message: ValidationFailed(
                message, details=()
            ),
            unsupported_module_message="不支持",
            missing_twin2d_message="缺少配置",
        )
        orig_locked = _twin2d_helpers.locked_dashboard
        orig_load_state = _twin2d_helpers.load_state
        monkeypatch.setattr(_twin2d_helpers, "locked_dashboard", _forbid_call)
        monkeypatch.setattr(_twin2d_helpers, "load_state", _forbid_call)
        readonly = await _twin2d_helpers.load_twin2d_target(
            session,
            dashboard_id=dashboard.id,
            node_id=node.id,
            expected_version=None,
            is_read_only=True,
            errors=errors,
        )
        assert readonly.state is None
        assert readonly.next_config is not readonly.previous_config

        monkeypatch.setattr(_twin2d_helpers, "locked_dashboard", orig_locked)
        monkeypatch.setattr(_twin2d_helpers, "load_state", orig_load_state)
        with pytest.raises(ValidationFailed):
            await _twin2d_helpers.load_twin2d_target(
                session,
                dashboard_id=dashboard.id,
                node_id=node.id,
                expected_version=None,
                is_read_only=False,
                errors=errors,
            )

        writable = await _twin2d_helpers.load_twin2d_target(
            session,
            dashboard_id=dashboard.id,
            node_id=node.id,
            expected_version=dashboard.row_version,
            is_read_only=False,
            errors=errors,
        )
        assert writable.state is not None
        writable.next_config["twin2d"]["version"] = 2
        hook_events: list[tuple[int, int]] = []

        async def _after_hook() -> None:
            """记录回调触发时配置已写入且版本号尚未递增。"""
            hook_events.append(
                (
                    writable.node.config_json["twin2d"]["version"],
                    writable.dashboard.row_version,
                )
            )

        saved_version = await _twin2d_helpers.persist_twin2d_scene(
            session,
            target=writable,
            state=writable.state,
            label="共享落库测试备份",
            caller_id=None,
            after_update=_after_hook,
        )
        assert saved_version == 2
        assert hook_events == [(2, 1)]
        assert node.config_json["twin2d"]["version"] == 2
        snapshots = (
            await session.scalars(
                select(DashboardSnapshot).where(
                    DashboardSnapshot.dashboard_id == dashboard.id
                )
            )
        ).all()
        assert len(snapshots) == 1
        snap_node = snapshots[0].document_json["nodes"][0]
        assert snap_node["config_json"]["twin2d"]["version"] == 1


async def test_style_import_and_clone_across_conflict_policies() -> None:
    """验证样式导入显式参数签名及 clone 在全部冲突策略下无需伪造请求模型。"""
    base_styles: list[dict[str, Any]] = [
        {"id": "card_base", "name": "基础卡", "prims": []}
    ]
    incoming = [{"id": "card_base", "name": "基础卡", "prims": [{"id": "x"}]}]

    error_styles = [dict(base_styles[0])]
    affected_err, conflicts_err = twin2d_style_service._handle_style_import(
        error_styles, incoming, "error"
    )
    assert affected_err == []
    assert conflicts_err[0].resolution == "error"

    skip_styles = [dict(base_styles[0])]
    affected_skip, conflicts_skip = twin2d_style_service._handle_style_import(
        skip_styles, incoming, "skip"
    )
    assert affected_skip == []
    assert conflicts_skip[0].resolution == "skipped"

    rename_styles = [dict(base_styles[0])]
    affected_ren, conflicts_ren = twin2d_style_service._handle_style_import(
        rename_styles, incoming, "rename"
    )
    assert affected_ren == ["card_base_2"]
    assert conflicts_ren[0].resolution == "renamed"

    overwrite_styles = [dict(base_styles[0])]
    affected_ov, conflicts_ov = twin2d_style_service._handle_style_import(
        overwrite_styles, incoming, "overwrite"
    )
    assert affected_ov == ["card_base"]
    assert conflicts_ov[0].resolution == "overwritten"
    assert overwrite_styles[0]["prims"] == [{"id": "x"}]

    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(session, dashboard, module_type="twin-2d-view")
        node.config_json = {"twin2d": _sample_twin2d_scene()}
        await session.flush()

        renamed_clone = await twin2d_style_service.manage_twin2d_styles(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dStyleManageIn(
                node_id=node.id,
                action="clone",
                source_style_id="card_base",
                new_style_id="card_base",
                new_style_name="基础卡",
                assign_to_entity_ids=["unit_2"],
                conflict_policy="rename",
                expected_version=dashboard.row_version,
            ),
            caller_id=None,
        )
        assert renamed_clone.affected_style_ids == ["card_base_2"]
        assert renamed_clone.reassigned_entity_ids == ["unit_2"]
        assert renamed_clone.conflicts[0].resolution == "renamed"
        assert node.config_json["twin2d"]["nodes"][1]["styleId"] == (
            "card_base_2"
        )


def test_geometry_fields_mapping_and_strict_bool_int_equality() -> None:
    """验证共享几何字段映射不可变且 same_compute_payload 严格区分布尔与整数。"""
    assert dict(node_edits.NODE_GEOMETRY_FIELDS) == {
        "x": "x_px",
        "y": "y_px",
        "w": "width_px",
        "h": "height_px",
        "z_index": "z_index",
        "is_visible": "is_visible",
    }
    with pytest.raises(TypeError):
        cast(dict[str, str], node_edits.NODE_GEOMETRY_FIELDS)["x"] = "bad"

    assert same_compute_payload(True, True) is True
    assert same_compute_payload(False, False) is True
    assert same_compute_payload(True, 1) is False
    assert same_compute_payload(False, 0) is False
    assert same_compute_payload({"flag": True}, {"flag": 1}) is False
    assert same_compute_payload([False, 1], [0, True]) is False
    assert same_compute_payload({"n": 1}, {"n": 1.0}) is True


async def test_node_edits_detects_bool_vs_int_config_change(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证局部编辑复用 same_compute_payload 后将布尔与整数切换识别为变更。

    Args: monkeypatch。
    """
    catalog = load_module_catalog()
    dashboard = Dashboard(
        id=uuid7(),
        project_id=uuid7(),
        name="大屏",
        row_version=1,
        design_width=1920,
        design_height=1080,
    )
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        module_type="header",
        x_px=0,
        y_px=0,
        width_px=200,
        height_px=120,
        z_index=1,
        is_visible=True,
        config_json={"scanlines": 1},
    )
    state = DashboardState(nodes=[node], bindings=[])
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        node_edits, "locked_dashboard", AsyncMock(return_value=dashboard)
    )
    monkeypatch.setattr(
        node_edits, "find_receipt", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(node_edits, "load_state", AsyncMock(return_value=state))
    monkeypatch.setattr(node_edits, "record_snapshot", lambda *_a, **_kw: None)

    receipt = await node_edits.apply_edits(
        session,
        node_edits.EditIdentity(
            dashboard=dashboard.id, caller=uuid7(), command=uuid7()
        ),
        EditBatch(
            expected_version=1,
            edits=[
                NodeEdit(
                    node_id=node.id,
                    set_config={"scanlines": True},
                    geometry=Geometry(x=0),
                )
            ],
        ),
        catalog,
    )
    assert receipt.node_ids == [node.id]
    assert receipt.saved_version == 2
    assert node.config_json["scanlines"] is True


async def test_binding_drafts_flag_and_candidate_untouched_compute() -> None:
    """验证绑定草稿校验开关默认值及候选预检不漏检未改动绑定的计算错误。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(session, dashboard, module_type="twin-2d-view")
        broken_compute = DashboardBinding(
            id=uuid7(),
            node_id=node.id,
            field_key="nodeValues[0].value",
            source_kind="computed",
            compute_json={"op": "sum", "inputs": ["nonexistent_slot"]},
        )
        session.add(broken_compute)
        await session.flush()

        default_drafts = state_service.binding_drafts([broken_compute])
        strict_drafts = state_service.binding_drafts(
            [broken_compute], should_check_compute_details=True
        )
        assert default_drafts[0].should_check_compute_details is False
        assert strict_drafts[0].should_check_compute_details is True

        state = DashboardState(nodes=[node], bindings=[broken_compute])
        checked = await candidate_check.check_loaded_candidate(
            session,
            dashboard=dashboard,
            state=state,
            payload=CandidateCheckIn(expected_version=dashboard.row_version),
            context=CONTEXT,
        )
        assert checked.is_ready is False
        assert any(
            issue.code == "compute_input_slot_unknown"
            for issue in checked.blocking_issues
        )


async def test_candidate_check_apply_single_edit_tracks_remapped_bindings() -> (
    None
):
    """验证候选局部编辑复用绑定重映射辅助后准确记录槽位与计算输入变更。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(session, dashboard, module_type="twin-2d-view")
        scene = _sample_twin2d_scene()
        node.config_json = {"twin2d": scene}
        direct_binding = DashboardBinding(
            id=uuid7(),
            node_id=node.id,
            field_key="nodeValues[0].value",
            source_kind="static",
            static_value_json=10,
        )
        derived_binding = DashboardBinding(
            id=uuid7(),
            node_id=node.id,
            field_key="nodeValues[1].value",
            source_kind="computed",
            compute_json={
                "op": "sum",
                "inputs": ["nodeValues[0].value"],
            },
        )
        session.add_all([direct_binding, derived_binding])
        await session.flush()

        swapped_scene = {
            **scene,
            "nodes": [scene["nodes"][1], scene["nodes"][0]],
        }
        state = DashboardState(
            nodes=[node], bindings=[direct_binding, derived_binding]
        )
        checked = await candidate_check.check_loaded_candidate(
            session,
            dashboard=dashboard,
            state=state,
            payload=CandidateCheckIn(
                expected_version=dashboard.row_version,
                edits=[
                    NodeEdit(
                        node_id=node.id,
                        set_config={"twin2d": swapped_scene},
                    )
                ],
            ),
            context=CONTEXT,
        )
        assert checked.is_ready is True
        assert checked.changes.updated_node_ids == [str(node.id)]
        assert checked.changes.updated_binding_keys == sorted(
            [
                f"{node.id}:nodeValues[0].value",
                f"{node.id}:nodeValues[1].value",
            ]
        )
        assert len(checked.binding_remaps) >= 2


async def test_project_crud_get_locked_populates_existing_row() -> None:
    """验证项目行锁查询携带 populate_existing 并在同会话刷新过期行数据。"""
    captured: list[tuple[str, bool]] = []

    class _CapturingSession:
        """记录编译后 PG SQL 与 populate_existing 选项的假会话。"""

        async def scalar(self, statement: Select[Any]) -> None:
            """采集语句 SQL 与执行选项。Args: statement。"""
            compiled = str(statement.compile(dialect=postgresql.dialect()))
            options = statement.get_execution_options()
            captured.append((compiled, bool(options.get("populate_existing"))))

    fake_session = cast(AsyncSession, _CapturingSession())
    project_id = uuid7()
    await project_crud.get_locked(fake_session, project_id, is_deleting=True)
    await project_crud.get_locked(fake_session, project_id, is_deleting=False)
    await project_crud.get_locked(
        fake_session, project_id, mode=RowLockMode.EXCLUSIVE
    )

    assert "FOR UPDATE" in captured[0][0]
    assert captured[0][1] is True
    assert "FOR KEY SHARE" in captured[1][0]
    assert captured[1][1] is True
    assert "FOR UPDATE" in captured[2][0]
    assert captured[2][1] is True

    async with dashboard_sqlite_session() as session:
        project = DashboardProject(
            name="并发主题刷新测试",
            custom_themes_json=[],
        )
        session.add(project)
        await session.flush()

        loaded = await project_crud.get(session, project.id)
        assert loaded is not None
        assert loaded.custom_themes_json == []

        fresh_themes = [
            {
                "id": str(uuid7()),
                "name": "外部并发写入主题",
                "mode": "dark",
                "tokens": {},
            }
        ]
        await session.execute(
            text(
                "UPDATE dashboard_projects "
                "SET custom_themes_json = :themes WHERE id = :project_id"
            ),
            {
                "themes": json.dumps(fresh_themes),
                "project_id": project.id.hex,
            },
        )
        refreshed = await project_crud.get_locked(
            session, project.id, mode=RowLockMode.EXCLUSIVE
        )
        assert refreshed is loaded
        assert refreshed is not None
        assert refreshed.custom_themes_json == fresh_themes


@pytest.mark.parametrize("sqlstate", ["55P03", "57014"])
async def test_locked_dashboard_and_project_map_lock_timeouts_to_conflict(
    sqlstate: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证大屏与项目加锁查询均将锁超时与语句超时映射为各自文案的版本冲突。

    Args: sqlstate, monkeypatch。
    """
    async with dashboard_sqlite_session() as session:

        async def _raise_timeout(*_args: object, **_kwargs: object) -> None:
            """抛出携带目标 SQLSTATE 的数据库超时异常。Args: _args, _kwargs。"""
            raise DBAPIError("SELECT", {}, _SqlstateError(sqlstate))

        monkeypatch.setattr(session, "execute", _raise_timeout)
        with pytest.raises(
            VersionConflict, match="大屏正被其他人保存，请稍后重新加载再试"
        ):
            await dashboard_service.locked_dashboard(session, uuid7())

        monkeypatch.setattr(session, "scalar", _raise_timeout)
        with pytest.raises(
            VersionConflict,
            match="项目主题正在被其他人保存，请稍后重新加载再试",
        ):
            await theme_service.locked_project(session, uuid7())


async def test_nested_box_prim_align_and_pipe_persist_remap_callback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证嵌套容器图元对齐与管道落库在存在重映射计划时执行绑定回写回调。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(session, dashboard, module_type="twin-2d-view")
        scene = _sample_twin2d_scene()
        scene["styles"][0]["prims"].append(
            {
                "id": "p_box",
                "kind": "box",
                "children": [
                    {
                        "id": "p_child",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 30, "top": 40},
                        "size": {"w": 40, "h": 18},
                        "src": {"kind": "lit", "text": "子项"},
                    }
                ],
            }
        )
        node.config_json = {"twin2d": scene}
        await session.flush()

        aligned = await twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dAlignIn(
                node_id=node.id,
                scope="style",
                style_id="card_base",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="nested",
                        axis="top",
                        prim_ids=["p_a", "p_child"],
                        anchor_prim_id="p_a",
                    )
                ],
                dry_run=True,
            ),
            caller_id=None,
        )
        assert aligned.changed_count == 1

        remap_calls: list[int] = []
        fake_plan = cast(Any, type("_Plan", (), {"has_changes": True})())

        async def _spy_apply_remap(
            _session: AsyncSession, _bindings: object, _plan: object
        ) -> None:
            """记录绑定重映射写入回调被触发。

            Args: _session, _bindings, _plan。
            """
            remap_calls.append(1)

        monkeypatch.setattr(
            twin2d_pipe_service,
            "plan_binding_remap",
            lambda *_args, **_kwargs: fake_plan,
        )
        monkeypatch.setattr(
            twin2d_pipe_service, "apply_db_binding_remap", _spy_apply_remap
        )
        created = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="create",
                from_entity_id="unit_1",
                from_port_id="out",
                to_entity_id="unit_2",
                to_port_id="in",
                expected_version=dashboard.row_version,
            ),
            caller_id=None,
        )
        assert created.saved_version == 2
        assert remap_calls == [1]


async def test_locked_project_reraises_non_timeout_and_reports_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证项目加锁透传非超时数据库错误并在项目不存在时返回未找到异常。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        with pytest.raises(ProjectNotFound, match="项目不存在"):
            await theme_service.locked_project(session, uuid7())

        async def _raise_connection_error(
            *_args: object, **_kwargs: object
        ) -> None:
            """抛出非超时连接异常。Args: _args, _kwargs。"""
            raise DBAPIError("SELECT", {}, _SqlstateError("08006"))

        monkeypatch.setattr(session, "scalar", _raise_connection_error)
        with pytest.raises(DBAPIError):
            await theme_service.locked_project(session, uuid7())
