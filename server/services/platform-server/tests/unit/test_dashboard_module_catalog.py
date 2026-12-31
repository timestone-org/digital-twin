"""验证模块清单装载、字段条件、槽位分类与槽键解析契约。"""

from pathlib import Path

import pytest

from platform_server.apps.dashboard.errors import ModuleCatalogUnreadable
from platform_server.apps.dashboard.schemas.module_type import (
    ConfigFieldConditionOut,
)
from platform_server.apps.dashboard.services import module_catalog
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
    parse_field_key,
)


def test_nested_conditions_round_trip_with_the_declared_scope() -> None:
    """校验嵌套字段显隐条件往返序列化保留作用域。"""
    local = {"key": "mode", "in": ["range"]}
    root = {"key": "shape", "in": ["tank"], "scope": "root"}
    for condition in (local, root):
        assert (
            ConfigFieldConditionOut.model_validate(condition).model_dump(
                by_alias=True
            )
            == condition
        )


def test_the_committed_catalog_registers_the_known_modules() -> None:
    """校验仓库内置模块目录注册了全部已知模块类型。"""
    catalog = load_module_catalog()
    assert catalog.known_types() == frozenset(
        {
            "action-button",
            "bar-chart",
            "calendar-heat",
            "category-combo-chart",
            "clock",
            "container",
            "data-card",
            "data-table",
            "footer",
            "gauge-card",
            "geo-map",
            "header",
            "image-block",
            "info-card",
            "info-feed",
            "info-list",
            "nav-tabs",
            "pie-chart",
            "radar-chart",
            "report-view",
            "text-block",
            "trend-chart",
            "twin-2d-view",
            "twin-view",
            "wind-compass",
        }
    )


def test_a_card_slot_is_an_entity_pinned_array() -> None:
    """校验信息卡片读数槽登记为实体钉死数组槽。"""
    slots = load_module_catalog().slots("info-card")
    assert slots.array_fields == {"cardValues": frozenset({"value", "aux"})}
    assert slots.entity_pinned == frozenset({"cardValues"})


def test_the_look_keys_are_the_top_keys_minus_the_content_keys() -> None:
    """校验观感键等于顶层配置键去除内容键。"""
    catalog = load_module_catalog()
    module = catalog.find("info-card")
    assert module is not None
    top = {field.key for field in module.config_schema}

    assert catalog.look_keys("info-card") == top - {
        "title",
        "items",
        "emptyText",
        "rules",
    }


def test_an_unregistered_module_type_has_no_look_keys() -> None:
    """校验未注册模块类型返回空观感键集合。"""
    assert load_module_catalog().look_keys("not-a-module") == frozenset()


def test_the_chrome_vocabulary_loads_with_the_module_table() -> None:
    """校验外壳词汇表随模块清单一同加载。"""
    catalog = load_module_catalog()

    assert "borderStyle" in catalog.chrome_key_names()
    assert len(catalog.chrome_key_names()) == len(catalog.chrome_keys)


def test_a_module_carries_the_description_the_agent_reads() -> None:
    """校验模块清单保留模块描述文本。"""
    module = load_module_catalog().find("gauge-card")
    assert module is not None
    assert module.description is not None
    assert "信息卡片" in module.description


def test_an_unknown_type_has_no_manifest() -> None:
    """校验未注册模块类型查询返回空。"""
    assert load_module_catalog().find("gauge-chart") is None


def test_slots_split_scalar_and_array_entries() -> None:
    """校验模块槽位正确区分标量槽与数组槽。"""
    slots = load_module_catalog().slots("twin-view")
    assert slots.scalar_keys == frozenset()
    assert slots.array_fields == {
        "animationValues": frozenset({"value"}),
        "modelEffectValues": frozenset({"value"}),
        "partValues": frozenset({"value"}),
        "partEffectValues": frozenset({"value"}),
        "anchorValues": frozenset({"value"}),
        "panelValues": frozenset({"value"}),
        "arrowValues": frozenset({"value"}),
        "flowValues": frozenset({"intensity", "active"}),
        "partFieldValues": frozenset({"value"}),
    }


def test_part_effect_rows_are_pinned_independently_of_tint() -> None:
    """效果与染色槽分别登记，允许只绑定部分部件的开关量。"""
    slots = load_module_catalog().slots("twin-view")
    assert "partEffectValues" in slots.entity_pinned
    assert "partValues" in slots.entity_pinned


def test_the_two_d_twin_slots_are_arrays_pinned_to_the_drawing() -> None:
    """校验二维孪生模块的节点与连线槽位均为实体钉死数组槽。"""
    slots = load_module_catalog().slots("twin-2d-view")
    assert slots.scalar_keys == frozenset()
    assert slots.array_fields == {
        "nodeValues": frozenset({"value"}),
        "nodeStatus": frozenset({"status"}),
        "edgeValues": frozenset({"active", "direction", "value"}),
    }
    assert slots.entity_pinned == frozenset(
        {"nodeValues", "nodeStatus", "edgeValues"}
    )


def test_an_unknown_type_has_no_slots() -> None:
    """校验未注册模块类型返回空槽位集合。"""
    slots = load_module_catalog().slots("gauge-chart")
    assert slots.scalar_keys == frozenset()
    assert slots.array_fields == {}


def test_a_scalar_key_parses_without_an_index() -> None:
    """校验标量槽键解析结果不含索引与子键。"""
    parsed = parse_field_key("sceneStatus")
    assert parsed is not None
    assert (parsed.slot, parsed.array_index, parsed.sub_key) == (
        "sceneStatus",
        None,
        None,
    )


def test_an_array_key_parses_into_slot_index_and_sub_key() -> None:
    """校验数组槽键正确解析出槽名、索引与子键。"""
    parsed = parse_field_key("hotspots[12].value")
    assert parsed is not None
    assert (parsed.slot, parsed.array_index, parsed.sub_key) == (
        "hotspots",
        12,
        "value",
    )


def test_a_camel_case_slot_parses() -> None:
    """校验小驼峰命名槽键可被正确解析。"""
    parsed = parse_field_key("anchorValues[0].value")
    assert parsed is not None
    assert (parsed.slot, parsed.array_index, parsed.sub_key) == (
        "anchorValues",
        0,
        "value",
    )


def test_a_non_numeric_index_does_not_parse() -> None:
    """校验非数字数组索引无法解析。"""
    assert parse_field_key("hotspots[a].value") is None


def test_a_missing_bracket_does_not_parse() -> None:
    """校验缺少方括号的数组槽键无法解析。"""
    assert parse_field_key("hotspots.value") is None


def test_a_slot_name_outside_the_allowed_shape_does_not_parse() -> None:
    """校验非法格式的槽名无法解析。"""
    assert parse_field_key("Hotspots[0].value") is None


def test_a_sub_key_outside_the_allowed_shape_does_not_parse() -> None:
    """校验非法格式的子键无法解析。"""
    assert parse_field_key("hotspots[0].Value") is None


def test_a_missing_catalog_file_fails_loudly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验清单文件缺失时抛出可读性异常。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        module_catalog, "CATALOG_FILE", Path("/nonexistent/module_types.json")
    )
    with pytest.raises(ModuleCatalogUnreadable):
        load_module_catalog()


def test_a_malformed_catalog_file_fails_loudly(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """校验清单文件格式非法时抛出可读性异常。

    Args: monkeypatch, tmp_path。
    """
    broken = tmp_path / "module_types.json"
    broken.write_text('{"modules": [{"type": "x"}]}', encoding="utf-8")
    monkeypatch.setattr(module_catalog, "CATALOG_FILE", broken)
    with pytest.raises(ModuleCatalogUnreadable):
        load_module_catalog()


def test_info_card_exposes_boolean_color_fields() -> None:
    """信息卡片布尔项暴露真假值颜色，并绑定 valueKind=boolean 条件。"""
    module = load_module_catalog().find("info-card")
    assert module is not None
    items_field = next(f for f in module.config_schema if f.key == "items")
    by_key = {f.key: f for f in items_field.item_schema or ()}
    for key in ("trueColor", "falseColor"):
        field = by_key[key]
        assert field.type == "color"
        assert field.default == ""
        assert field.when is not None
        assert field.when.model_dump(by_alias=True) == {
            "key": "valueKind",
            "in": ["boolean"],
        }
