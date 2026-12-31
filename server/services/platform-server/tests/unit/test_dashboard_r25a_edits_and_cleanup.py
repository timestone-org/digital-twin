"""验证 R25a 局部编辑/校验管线去重优化（F-139）与死代码清理（F-144）。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.crud import publish as publish_crud
from platform_server.apps.dashboard.crud.thumbnail import thumbnail_crud
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
    DashboardThumbnail,
)
from platform_server.apps.dashboard.schemas import binding as binding_schema
from platform_server.apps.dashboard.schemas import theme as theme_schema
from platform_server.apps.dashboard.schemas.authoring_ops import (
    MutateConfigRowsIn,
)
from platform_server.apps.dashboard.schemas.module_type import (
    BindingSpecOut,
    ChromeKeyOut,
    ConfigFieldOut,
    ModuleDefaultSizeOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit
from platform_server.apps.dashboard.schemas.thumbnail import ThumbnailPutIn
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dAlignGroupIn,
    Twin2dAlignIn,
)
from platform_server.apps.dashboard.services import (
    binding_remap,
    binding_rules,
    config_row_service,
    data_quality_slots,
    edit_values,
    thumbnail_service,
    twin2d_layout_service,
)
from platform_server.apps.dashboard.services.drafts import BindingDraft
from platform_server.apps.dashboard.services.module_catalog import (
    ModuleCatalog,
    load_module_catalog,
)
from unit.dashboard_sqlite import dashboard_sqlite_session


def _boiler_scene(count: int = 3) -> dict[str, Any]:
    """构造带单位精度槽位与对齐图元的 2D 锅炉场景。Args: count。"""
    return {
        "version": 1,
        "styles": [
            {
                "id": "boiler_style",
                "name": "锅炉",
                "size": {"w": 160, "h": 110},
                "slots": [
                    {
                        "key": "pressure",
                        "label": "压力",
                        "unit": "MPa",
                        "precision": 2,
                    },
                    {
                        "key": "flow",
                        "label": "流量",
                        "unit": "t/h",
                        "precision": 1,
                    },
                ],
                "prims": [
                    {
                        "id": "p_label",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 10, "top": 12},
                        "size": {"w": 40, "h": 18},
                        "text": "压力",
                    },
                    {
                        "id": "p_value",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 82, "top": 28},
                        "size": {"w": 48, "h": 18},
                        "src": {"kind": "slot", "slot": "pressure"},
                    },
                    {
                        "id": "p_flow",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 82, "top": 52},
                        "size": {"w": 48, "h": 18},
                        "src": {"kind": "slot", "slot": "flow"},
                    },
                ],
            }
        ],
        "nodes": [
            {
                "id": f"boiler_{index}",
                "name": f"{index}号锅炉",
                "styleId": "boiler_style",
                "x": 100 + index * 200,
                "y": 100,
            }
            for index in range(1, count + 1)
        ],
        "edges": [],
    }


async def _seed_dashboard_node(
    session: Any, *, config_json: dict[str, Any]
) -> tuple[Dashboard, DashboardNode]:
    """在内存 SQLite 中种入带单个 2D 孪生节点的大屏。

    Args: session, config_json。
    """
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="测试项目", created_at=now, updated_at=now
    )
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="测试大屏",
        row_version=2,
        design_width=1920,
        design_height=1080,
        created_at=now,
        updated_at=now,
    )
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        client_key="main-node",
        module_type="twin-2d-view",
        x_px=20,
        y_px=20,
        width_px=1600,
        height_px=900,
        z_index=1,
        config_json=config_json,
        created_at=now,
        updated_at=now,
    )
    session.add(project)
    await session.flush()
    session.add(dashboard)
    await session.flush()
    session.add(node)
    await session.flush()
    return dashboard, node


def test_f139_edit_values_linear_finite_check_precedence_and_single_parse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证局部编辑线性有限数扫描、未知键优先于非有限数及单次路径解析。

    Args: monkeypatch。
    """
    catalog = ModuleCatalog(
        catalog_version=1,
        modules=(
            ModuleTypeOut(
                type="probe-card",
                display_name="测试卡",
                category="基础",
                default_size=ModuleDefaultSizeOut(width=200, height=120),
                config_schema=[
                    ConfigFieldOut(key="style", label="样式", type="style"),
                    ConfigFieldOut(
                        key="nested",
                        label="嵌套",
                        type="object",
                        fields=[
                            ConfigFieldOut(
                                key="inner",
                                label="内层",
                                type="object",
                                fields=[
                                    ConfigFieldOut(
                                        key="label", label="标签", type="string"
                                    )
                                ],
                            )
                        ],
                    ),
                ],
            ),
        ),
        chrome_keys=(ChromeKeyOut(key="radius", type="number"),),
    )

    finite_calls = 0
    parse_calls = 0
    orig_finite = edit_values._check_finite_json
    orig_parse = edit_values._parse_patch_path

    def _spy_finite(value: object, path: str) -> None:
        """统计 _check_finite_json 递归访问节点数。Args: value, path。"""
        nonlocal finite_calls
        finite_calls += 1
        orig_finite(value, path)

    def _spy_parse(raw_path: str) -> list[Any]:
        """统计 _parse_patch_path 调用次数。Args: raw_path。"""
        nonlocal parse_calls
        parse_calls += 1
        return orig_parse(raw_path)

    monkeypatch.setattr(edit_values, "_check_finite_json", _spy_finite)
    monkeypatch.setattr(edit_values, "_parse_patch_path", _spy_parse)

    edit = NodeEdit(
        node_id=uuid7(),
        set_config={"nested": {"inner": {"label": "ok"}}},
        patch_config={
            "nested.inner.label": "updated",
            "__cardStyle.radius": 8,
        },
    )
    updated, _ = edit_values.apply_config_edit({}, edit, "probe-card", catalog)
    assert updated["nested"]["inner"]["label"] == "updated"
    assert updated["__cardStyle"]["radius"] == 8
    assert parse_calls == 2
    assert finite_calls == 7

    expected_unknown_msg = "未知配置键，请查看模块或节点手册"
    unknown_set = NodeEdit.model_construct(
        node_id=uuid7(),
        set_config={"unknown_key": float("nan")},
        patch_config={},
    )
    with pytest.raises(ValidationFailed) as set_err:
        edit_values.check_edit(unknown_set, "probe-card", catalog)
    assert set_err.value.details[0].message == expected_unknown_msg

    unknown_patch = NodeEdit.model_construct(
        node_id=uuid7(),
        set_config={},
        patch_config={"unknown_key": float("inf")},
    )
    with pytest.raises(ValidationFailed) as patch_err:
        edit_values.check_edit(unknown_patch, "probe-card", catalog)
    assert patch_err.value.details[0].message == expected_unknown_msg

    opaque_nan = NodeEdit.model_construct(
        node_id=uuid7(),
        set_config={"style": {"deep": [float("nan")]}},
        patch_config={},
    )
    with pytest.raises(ValidationFailed) as nan_err:
        edit_values.check_edit(opaque_nan, "probe-card", catalog)
    assert nan_err.value.details[0].field == "set_config.style.deep[0]"
    assert nan_err.value.details[0].message == "需要有限数值"

    fallback_cfg: dict[str, Any] = {}
    edit_values._apply_patch_entry(fallback_cfg, "nested.inner.label", "direct")
    assert fallback_cfg["nested"]["inner"]["label"] == "direct"


async def test_f139_config_row_service_resolves_twin_rows_twice_not_four_times(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证配置行增删对孪生行表仅解析前后各一次而非四次。Args: monkeypatch。"""
    resolve_2d_calls = 0
    orig_2d = binding_remap.resolve_twin2d_binding_rows

    def _spy_2d(scene: Any, *, builtin_slots: Any = None) -> Any:
        """统计 resolve_twin2d_binding_rows 调用次数。

        Args: scene, builtin_slots。
        """
        nonlocal resolve_2d_calls
        resolve_2d_calls += 1
        return orig_2d(scene, builtin_slots=builtin_slots)

    monkeypatch.setattr(
        config_row_service, "resolve_twin2d_binding_rows", _spy_2d
    )
    monkeypatch.setattr(binding_remap, "resolve_twin2d_binding_rows", _spy_2d)

    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_dashboard_node(
            session, config_json={"twin2d": _boiler_scene(3)}
        )
        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="nodeValues[0].value",
                    source_kind="static",
                    static_value_json=1,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="nodeValues[2].value",
                    source_kind="static",
                    static_value_json=2,
                ),
            ]
        )
        await session.flush()

        result = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=node.id,
                field_key="twin2d.nodes",
                action="remove",
                entity_id="boiler_1",
                dry_run=True,
            ),
            catalog=load_module_catalog(),
            caller_id=uuid7(),
        )
        assert resolve_2d_calls == 2
        assert {impact.impact for impact in result.affected_bindings} == {
            "dropped",
            "reindexed",
        }


def test_f139_config_row_twin3d_and_missing_subdoc_table_helper() -> None:
    """验证 3D 孪生与缺失子文档的行表解析与身份映射辅助行为。"""
    table_3d = config_row_service._resolve_twin_row_table(
        "twin-view", {"twin": {"parts": [{"id": "fan_1", "name": "风机"}]}}
    )
    assert table_3d is not None
    assert config_row_service._resolve_twin_row_table("twin-view", {}) is None
    assert config_row_service._identities_from_table(None) == {}


def test_f139_data_quality_slots_resolves_twin2d_rows_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据质量槽位元数据提取仅解析一次 2D 绑定行表。Args: monkeypatch。"""
    calls = 0
    orig = data_quality_slots.resolve_twin2d_binding_rows

    def _spy(scene: Any) -> Any:
        """统计 resolve_twin2d_binding_rows 调用次数。Args: scene。"""
        nonlocal calls
        calls += 1
        return orig(scene)

    monkeypatch.setattr(data_quality_slots, "resolve_twin2d_binding_rows", _spy)
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=uuid7(),
        module_type="twin-2d-view",
        x_px=0,
        y_px=0,
        width_px=800,
        height_px=600,
        z_index=0,
        config_json={"twin2d": _boiler_scene(2)},
    )
    meta = data_quality_slots.slot_meta_map(node)
    assert calls == 1
    assert meta["nodeValues[0].value"].unit == "MPa"
    assert meta["nodeValues[0].value"].precision == 2
    assert meta["nodeValues[1].value"].unit == "t/h"
    assert meta["nodeValues[1].value"].precision == 1


async def test_f139_twin2d_layout_align_walks_prims_once_and_updates_positions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 2D 图元对齐写回样式坐标时不再重复遍历图元树且覆盖模式正常。

    Args: monkeypatch。
    """
    walk_calls = 0
    orig_walk = twin2d_layout_service._walk_prims_map

    def _spy_walk(prims: Any) -> dict[str, dict[str, Any]]:
        """统计 _walk_prims_map 调用次数。Args: prims。"""
        nonlocal walk_calls
        walk_calls += 1
        return orig_walk(prims)

    monkeypatch.setattr(twin2d_layout_service, "_walk_prims_map", _spy_walk)

    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_dashboard_node(
            session, config_json={"twin2d": _boiler_scene(1)}
        )
        style_out = await twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dAlignIn(
                node_id=node.id,
                scope="style",
                style_id="boiler_style",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="g1",
                        axis="top",
                        prim_ids=["p_label", "p_value"],
                    )
                ],
                expected_version=2,
            ),
            caller_id=uuid7(),
        )
        assert walk_calls == 1
        assert style_out.changed_count == 1
        prims = node.config_json["twin2d"]["styles"][0]["prims"]
        assert prims[1]["at"]["top"] == 12.0

        override_out = await twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dAlignIn(
                node_id=node.id,
                scope="node_override",
                entity_id="boiler_1",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="g2",
                        axis="left",
                        prim_ids=["p_label", "p_value"],
                    )
                ],
                expected_version=3,
            ),
            caller_id=uuid7(),
        )
        assert override_out.changed_count == 1
        assert (
            node.config_json["twin2d"]["nodes"][0]["patch"]["p_value"]["at"][
                "left"
            ]
            == 10.0
        )


def test_f139_module_catalog_prebuilt_indexes_and_equality() -> None:
    """验证模块目录预构建只读索引保持 O(1) 复用与值相等语义。"""
    catalog_a = load_module_catalog()
    catalog_b = load_module_catalog()
    assert catalog_a == catalog_b
    assert catalog_a.known_types() is catalog_a.known_types()
    assert catalog_a.chrome_key_names() is catalog_a.chrome_key_names()
    assert catalog_a.slots("twin-2d-view") is catalog_a.slots("twin-2d-view")
    assert catalog_a.find("twin-2d-view") is catalog_a.find("twin-2d-view")
    assert catalog_a.chrome_key("radius") is catalog_a.chrome_key("radius")
    empty_slots = catalog_a.slots("nonexistent-module")
    assert empty_slots.scalar_keys == frozenset()
    assert empty_slots.array_fields == {}


def test_f139_binding_rules_parses_each_field_key_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证绑定槽校验对每条绑定仅解析一次 field_key 且保持错误顺序。

    Args: monkeypatch。
    """
    catalog = ModuleCatalog(
        catalog_version=1,
        modules=(
            ModuleTypeOut(
                type="probe-view",
                display_name="测试组件",
                category="基础",
                default_size=ModuleDefaultSizeOut(width=100, height=100),
                bindings=[
                    BindingSpecOut(
                        key="hotspots",
                        label="热点",
                        data_type="number",
                        is_array=True,
                        array_fields=[
                            BindingSpecOut(
                                key="value", label="读数", data_type="number"
                            )
                        ],
                    )
                ],
            ),
        ),
    )
    parse_calls = 0
    orig_parse = binding_rules.parse_field_key

    def _spy_parse(field_key: str) -> Any:
        """统计 parse_field_key 调用次数。Args: field_key。"""
        nonlocal parse_calls
        parse_calls += 1
        return orig_parse(field_key)

    monkeypatch.setattr(binding_rules, "parse_field_key", _spy_parse)

    node_id = uuid7()
    drafts = [
        BindingDraft(
            node_id=node_id,
            field_key="hotspots[0].unknown",
            source_kind="static",
            field_path="b[0]",
            static_value_json=1,
            has_static_value=True,
        ),
        BindingDraft(
            node_id=node_id,
            field_key="hotspots[2].value",
            source_kind="static",
            field_path="b[1]",
            static_value_json=2,
            has_static_value=True,
        ),
        BindingDraft(
            node_id=node_id,
            field_key="hotspots[2].value",
            source_kind="static",
            field_path="b[2]",
            static_value_json=3,
            has_static_value=True,
        ),
    ]
    issues = binding_rules.check_field_keys(
        drafts, module_types={node_id: "probe-view"}, catalog=catalog
    )
    assert parse_calls == len(drafts)
    assert [issue.code for issue in issues] == [
        "field_key_unknown",
        "field_key_taken",
        "array_index_gap",
    ]

    compute_issues = binding_rules.check_compute_details(
        [
            BindingDraft(
                node_id=node_id,
                field_key="hotspots[0].value",
                source_kind="computed",
                field_path="c[0]",
                compute_json={"op": "sum", "inputs": ["hotspots[1].value"]},
                should_check_compute_details=True,
            )
        ],
        module_types={node_id: "probe-view"},
        catalog=catalog,
    )
    assert compute_issues == []


async def test_f144_put_thumbnail_skips_noop_flush_and_dead_defs_removed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证缩略图保存不触发冗余 flush 且已清除三处零调用死代码定义。

    Args: monkeypatch。
    """
    assert not hasattr(binding_schema, "BindingListParams")
    assert not hasattr(theme_schema, "THEME_MODES")
    assert not hasattr(publish_crud, "realtime_node_keys_of")

    dashboard_id = uuid7()
    stored = DashboardThumbnail(
        dashboard_id=dashboard_id,
        data="data:image/jpeg;base64,abc",
        updated_at=datetime.now(UTC),
    )
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        thumbnail_service,
        "require_dashboard",
        AsyncMock(return_value=object()),
    )
    upsert_mock = AsyncMock(return_value=stored)
    monkeypatch.setattr(thumbnail_crud, "upsert", upsert_mock)

    out = await thumbnail_service.put_thumbnail(
        session,
        dashboard_id=dashboard_id,
        payload=ThumbnailPutIn(data="data:image/jpeg;base64,abc"),
    )
    assert out.dashboard_id == dashboard_id
    assert out.data == "data:image/jpeg;base64,abc"
    assert upsert_mock.await_count == 1
    assert session.flush.await_count == 0
