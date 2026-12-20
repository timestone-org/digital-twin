"""验证大屏绑定的槽键、数组索引、来源与引用点位校验契约。"""

import uuid
from typing import Any

from lib.utils.ids import uuid7
from platform_server.apps.dashboard.schemas.module_type import (
    BindingSpecOut,
    ModuleDefaultSizeOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.services.binding_rules import (
    check_field_keys,
    check_sources,
    referenced_node_keys,
)
from platform_server.apps.dashboard.services.drafts import BindingDraft
from platform_server.apps.dashboard.services.module_catalog import (
    ModuleCatalog,
)
from platform_server.apps.dashboard.source_kinds import SOURCE_KINDS

SIZE = ModuleDefaultSizeOut(width=100, height=100)  # 测试模块默认尺寸


def _list_style_module() -> ModuleTypeOut:
    """构造含标量槽与列表式数组槽的测试模块。"""
    return ModuleTypeOut(
        type="probe-view",
        display_name="试验件",
        category="试验",
        default_size=SIZE,
        bindings=[
            BindingSpecOut(
                key="sceneStatus", label="场景状态", data_type="string"
            ),
            BindingSpecOut(
                key="hotspots",
                label="热点",
                data_type="number",
                is_array=True,
                array_fields=[
                    BindingSpecOut(
                        key="value", label="读数", data_type="number"
                    ),
                    BindingSpecOut(key="state", label="状态", data_type="enum"),
                ],
            ),
        ],
    )


def _entity_pinned_module() -> ModuleTypeOut:
    """构造含实体钉死数组槽的测试模块。"""
    return ModuleTypeOut(
        type="probe-scene",
        display_name="带实体的试验件",
        category="试验",
        default_size=SIZE,
        bindings=[
            BindingSpecOut(
                key="anchorValues",
                label="锚点读数",
                data_type="number",
                is_array=True,
                is_entity_pinned=True,
                array_fields=[
                    BindingSpecOut(
                        key="value", label="读数", data_type="number"
                    ),
                ],
            ),
        ],
    )


def _fixture_catalog() -> ModuleCatalog:
    """构造覆盖列表槽、实体槽与无槽模块的测试目录。"""
    return ModuleCatalog(
        catalog_version=1,
        modules=(
            _list_style_module(),
            _entity_pinned_module(),
            ModuleTypeOut(
                type="probe-block",
                display_name="不取数的件",
                category="试验",
                default_size=SIZE,
            ),
        ),
    )


CATALOG = _fixture_catalog()  # 测试模块目录
SOURCE_ID = "0192f0c0-0000-7000-8000-00000000abcd"  # 测试数据源 ID
KNOWN_KEY = f"{SOURCE_ID}:outlet_temp"  # 已知点位标识
KNOWN = frozenset({KNOWN_KEY})  # 已知点位集合
DATASET_KEY = "ds:pv_daily:yield_kwh"  # 台账列测试标识


def binding(
    node_id: uuid.UUID,
    field_key: str,
    *,
    source_kind: str = "static",
    payload: dict[str, Any] | None = None,
) -> BindingDraft:
    """构造绑定校验草稿。

    Args: node_id, field_key, source_kind, payload。
    """
    given = payload or {}
    return BindingDraft(
        node_id=node_id,
        field_key=field_key,
        source_kind=source_kind,
        field_path="",
        node_key=given.get("node_key"),
        compute_json=given.get("compute_json"),
        detail_json=given.get("detail_json"),
        static_value_json=1 if source_kind == "static" else None,
        has_static_value=source_kind == "static",
    )


def codes(issues: list[Any]) -> list[str]:
    """提取校验问题中的排序后错误码列表。

    Args: issues。
    """
    return sorted(item.code for item in issues)


def test_a_declared_scalar_slot_passes() -> None:
    """校验已声明的标量槽绑定通过校验。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "sceneStatus")],
        module_types={node_id: "probe-view"},
        catalog=CATALOG,
    )
    assert issues == []


def test_a_slot_the_module_never_declared_is_rejected() -> None:
    """校验未声明的槽键被拒绝。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "title")],
        module_types={node_id: "probe-view"},
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["field_key_unknown"]


def test_a_module_without_slots_rejects_every_binding() -> None:
    """校验无绑定槽的模块拒绝所有绑定。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "sceneStatus")],
        module_types={node_id: "probe-block"},
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["field_key_unknown"]


def test_array_slots_accept_declared_sub_keys() -> None:
    """校验数组槽接受已声明的子键。"""
    node_id = uuid7()
    issues = check_field_keys(
        [
            binding(node_id, "hotspots[0].value"),
            binding(node_id, "hotspots[0].state"),
            binding(node_id, "hotspots[1].value"),
        ],
        module_types={node_id: "probe-view"},
        catalog=CATALOG,
    )
    assert issues == []


def test_an_array_sub_key_outside_the_manifest_is_rejected() -> None:
    """校验未声明的数组槽子键被拒绝。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "hotspots[0].pressure")],
        module_types={node_id: "probe-view"},
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["field_key_unknown"]


def test_an_array_index_that_skips_zero_is_rejected() -> None:
    """校验列表数组槽未从零开始时报错。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "hotspots[7].value")],
        module_types={node_id: "probe-view"},
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["array_index_gap"]


def test_a_gap_inside_an_array_run_is_rejected() -> None:
    """校验列表数组槽存在索引缺口时报错。"""
    node_id = uuid7()
    issues = check_field_keys(
        [
            binding(node_id, "hotspots[0].value"),
            binding(node_id, "hotspots[2].value"),
        ],
        module_types={node_id: "probe-view"},
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["array_index_gap"]


def test_binding_one_slot_twice_conflicts() -> None:
    """校验重复绑定同一槽键时报错。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "sceneStatus"), binding(node_id, "sceneStatus")],
        module_types={node_id: "probe-view"},
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["field_key_taken"]


def test_a_field_key_that_does_not_parse_is_rejected() -> None:
    """校验无法解析的槽键被拒绝。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "hotspots.value")],
        module_types={node_id: "probe-view"},
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["field_key_unknown"]


def test_bindings_on_an_unknown_node_are_left_to_the_node_rules() -> None:
    """校验未知节点的绑定跳过槽键检查。"""
    issues = check_field_keys(
        [binding(uuid7(), "sceneStatus")],
        module_types={},
        catalog=CATALOG,
    )
    assert issues == []


def test_a_misspelled_source_kind_is_rejected() -> None:
    """校验未注册的数据来源类型被拒绝。"""
    issues = check_sources(
        [binding(uuid7(), "sceneStatus", source_kind="opuca")],
        known_node_keys=KNOWN,
    )
    assert codes(list(issues)) == ["source_kind_unknown"]


def test_a_realtime_binding_without_a_point_is_rejected() -> None:
    """校验缺少点位标识的实时绑定被拒绝。"""
    issues = check_sources(
        [binding(uuid7(), "sceneStatus", source_kind="opcua")],
        known_node_keys=KNOWN,
    )
    assert codes(list(issues)) == ["source_payload_missing"]


def test_a_realtime_binding_on_a_known_point_passes() -> None:
    """校验引用已知点位的实时绑定通过校验。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="opcua",
                payload={"node_key": KNOWN_KEY},
            )
        ],
        known_node_keys=KNOWN,
    )
    assert issues == []


def test_a_point_outside_the_catalog_is_rejected() -> None:
    """校验引用不存在点位的实时绑定被拒绝。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="opcua",
                payload={"node_key": f"{SOURCE_ID}:missing"},
            )
        ],
        known_node_keys=KNOWN,
    )
    assert codes(list(issues)) == ["point_not_found"]


def test_a_point_identity_without_a_source_uuid_is_rejected() -> None:
    """校验缺少数据源前缀的点位标识被拒绝。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="opcua",
                payload={"node_key": "outlet_temp"},
            )
        ],
        known_node_keys=KNOWN,
    )
    assert codes(list(issues)) == ["node_key_malformed"]


def test_a_history_binding_reads_its_point_out_of_the_detail() -> None:
    """校验历史绑定从详情载荷中读取并校验点位标识。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="archive",
                payload={
                    "detail_json": {
                        "node_key": KNOWN_KEY,
                        "range": {"limit": 10},
                    }
                },
            )
        ],
        known_node_keys=KNOWN,
    )
    assert issues == []


def test_a_history_binding_pointing_nowhere_is_rejected() -> None:
    """校验引用不存在点位的历史绑定被拒绝。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="archive",
                payload={"detail_json": {"node_key": f"{SOURCE_ID}:missing"}},
            )
        ],
        known_node_keys=KNOWN,
    )
    assert [(item.field, item.code) for item in issues] == [
        ("detail_json", "point_not_found")
    ]


def test_a_dataset_binding_with_a_detail_passes() -> None:
    """校验包含详情载荷的台账绑定通过校验。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="dataset",
                payload={
                    "detail_json": {
                        "dataset_key": DATASET_KEY,
                        "range": {"last_window": "1h"},
                    }
                },
            )
        ],
        known_node_keys=KNOWN,
    )
    assert issues == []


def test_a_dataset_binding_without_a_detail_is_rejected() -> None:
    """校验缺少详情载荷的台账绑定返回字段错误。"""
    issues = check_sources(
        [binding(uuid7(), "sceneStatus", source_kind="dataset")],
        known_node_keys=KNOWN,
    )
    assert [(item.field, item.code) for item in issues] == [
        ("detail_json", "source_payload_missing")
    ]


def test_a_dataset_column_is_not_looked_up_as_a_point() -> None:
    """校验台账绑定不计入点位引用集合。"""
    keys = referenced_node_keys(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="dataset",
                payload={
                    "detail_json": {
                        "dataset_key": DATASET_KEY,
                        "range": {},
                    }
                },
            )
        ]
    )
    assert keys == frozenset()


def test_every_registered_source_kind_asks_for_its_payload() -> None:
    """校验每种已注册来源类型缺少载荷时均报缺失错误。"""
    for kind in SOURCE_KINDS:
        issues = check_sources(
            [
                BindingDraft(
                    node_id=uuid7(),
                    field_key="sceneStatus",
                    source_kind=kind,
                    field_path="",
                )
            ],
            known_node_keys=KNOWN,
        )
        assert codes(list(issues)) == ["source_payload_missing"]


def test_a_derived_binding_needs_a_registered_operator() -> None:
    """校验计算绑定使用未注册算子时被拒绝。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="computed",
                payload={"compute_json": {"op": "median", "inputs": ["a"]}},
            )
        ],
        known_node_keys=KNOWN,
    )
    assert codes(list(issues)) == ["compute_spec_invalid"]


def test_a_derived_binding_needs_an_inputs_array() -> None:
    """校验计算绑定输入非数组时被拒绝。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="computed",
                payload={"compute_json": {"op": "sum", "inputs": "value"}},
            )
        ],
        known_node_keys=KNOWN,
    )
    assert codes(list(issues)) == ["compute_spec_invalid"]


def test_a_well_formed_derived_binding_passes() -> None:
    """校验格式合法的计算绑定通过校验。"""
    issues = check_sources(
        [
            binding(
                uuid7(),
                "sceneStatus",
                source_kind="computed",
                payload={"compute_json": {"op": "sum", "inputs": ["a", "b"]}},
            )
        ],
        known_node_keys=KNOWN,
    )
    assert issues == []


def test_only_point_backed_sources_are_looked_up() -> None:
    """校验仅提取依赖点位的绑定标识。"""
    node_id = uuid7()
    keys = referenced_node_keys(
        [
            binding(node_id, "sceneStatus"),
            binding(
                node_id,
                "hotspots[0].value",
                source_kind="opcua",
                payload={"node_key": KNOWN_KEY},
            ),
        ]
    )
    assert keys == frozenset({KNOWN_KEY})


def test_an_entity_pinned_slot_may_skip_rows() -> None:
    """校验实体钉死数组槽允许跳过起始索引。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "anchorValues[3].value")],
        module_types={node_id: "probe-scene"},
        catalog=CATALOG,
    )
    assert issues == []


def test_an_entity_pinned_slot_may_leave_a_hole_in_the_middle() -> None:
    """校验实体钉死数组槽允许中间留空索引。"""
    node_id = uuid7()
    issues = check_field_keys(
        [
            binding(node_id, "anchorValues[0].value"),
            binding(node_id, "anchorValues[2].value"),
        ],
        module_types={node_id: "probe-scene"},
        catalog=CATALOG,
    )
    assert issues == []


def test_an_entity_pinned_slot_still_rejects_a_duplicate_row() -> None:
    """校验实体钉死数组槽仍拒绝重复键。"""
    node_id = uuid7()
    issues = check_field_keys(
        [
            binding(node_id, "anchorValues[1].value"),
            binding(node_id, "anchorValues[1].value"),
        ],
        module_types={node_id: "probe-scene"},
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["field_key_taken"]


def test_an_unknown_module_type_keeps_the_contiguity_check() -> None:
    """校验未知模块类型保留数组索引连续性检查。"""
    node_id = uuid7()
    issues = check_field_keys(
        [binding(node_id, "anchorValues[3].value")],
        module_types={node_id: "never-registered"},
        catalog=CATALOG,
    )
    assert "array_index_gap" in codes(list(issues))
