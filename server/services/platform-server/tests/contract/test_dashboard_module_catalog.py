"""验证服务端模块清单与前端契约定义保持一致。"""

import json
import re
from pathlib import Path
from typing import Any, get_args

from platform_server.apps.dashboard.schemas.module_type import (
    BindingDataType,
    ChromeKeyType,
    ConfigFieldSpan,
    ConfigFieldType,
    ModuleChrome,
    ModuleRegion,
)
from platform_server.apps.dashboard.services.binding_remap import (
    supports_binding_remap,
)
from platform_server.apps.dashboard.services.config_row_service import (
    REGULAR_ARRAY_BINDING_SLOTS,
)
from platform_server.apps.dashboard.services.module_catalog import CATALOG_FILE
from platform_server.apps.dashboard.source_kinds import (
    COMPUTE_OPS,
    SOURCE_KINDS,
)

ROOT = Path(__file__).resolve().parents[5]  # 仓库根目录
CONTRACTS = ROOT / "web" / "packages" / "contracts" / "src"  # 前端契约目录
# 闭合联合常量匹配模式
_UNION = re.compile(
    r"export const (?P<name>\w+) = \[(?P<body>[^\]]*)\] as const", re.DOTALL
)
_MEMBER = re.compile(r"'([^']+)'")  # 联合字符串成员匹配模式
_CHROME_KEY = re.compile(r"\{\s*key:\s*'([^']+)'")  # 外壳键名匹配模式

EXPECTED_TYPES = frozenset(  # 已登记的模块类型集合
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
        "info-card",
        "info-feed",
        "info-list",
        "image-block",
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

MIN_DESCRIPTION_LENGTH = 60  # 模块说明最小字数下限


def frontend_unions(file_name: str) -> dict[str, frozenset[str]]:
    """提取前端契约文件中的闭合联合集合。Args: file_name。"""
    text = (CONTRACTS / file_name).read_text(encoding="utf-8")
    return {
        match.group("name"): frozenset(_MEMBER.findall(match.group("body")))
        for match in _UNION.finditer(text)
    }


def catalog_json() -> dict[str, Any]:
    """读取已提交的模块清单文件。"""
    parsed: dict[str, Any] = json.loads(
        CATALOG_FILE.read_text(encoding="utf-8")
    )
    return parsed


def walk_config_fields(fields: list[Any]) -> list[dict[str, Any]]:
    """展平配置字段及其嵌套子字段列表。Args: fields。"""
    flat: list[dict[str, Any]] = []
    for field in fields:
        flat.append(field)
        flat.extend(walk_config_fields(field.get("item_schema") or []))
        flat.extend(walk_config_fields(field.get("fields") or []))
    return flat


def walk_bindings(specs: list[Any]) -> list[dict[str, Any]]:
    """展平绑定槽及其嵌套子槽列表。Args: specs。"""
    flat: list[dict[str, Any]] = []
    for spec in specs:
        flat.append(spec)
        flat.extend(walk_bindings(spec.get("array_fields") or []))
    return flat


def test_the_committed_catalog_holds_the_first_phase_modules() -> None:
    """验证清单包含全部已登记模块类型。"""
    types = {module["type"] for module in catalog_json()["modules"]}
    assert types == EXPECTED_TYPES


def test_every_committed_module_carries_a_description() -> None:
    """验证每个模块均包含满足长度下限的功能说明。"""
    thin = [
        module["type"]
        for module in catalog_json()["modules"]
        if len(module.get("description") or "") < MIN_DESCRIPTION_LENGTH
    ]
    assert thin == []


def test_the_config_field_types_match_the_frontend_union() -> None:
    """验证配置字段类型枚举与前端契约一致。"""
    unions = frontend_unions("module.ts")
    assert set(get_args(ConfigFieldType)) == unions["CONFIG_FIELD_TYPES"]


def test_the_field_spans_match_the_frontend_union() -> None:
    """验证配置字段跨度枚举与前端契约一致。"""
    unions = frontend_unions("module.ts")
    assert set(get_args(ConfigFieldSpan)) == unions["CONFIG_FIELD_SPANS"]


def test_the_binding_data_types_match_the_frontend_union() -> None:
    """验证绑定数据类型枚举与前端契约一致。"""
    unions = frontend_unions("module.ts")
    assert set(get_args(BindingDataType)) == unions["BINDING_DATA_TYPES"]


def test_the_module_chromes_match_the_frontend_union() -> None:
    """验证模块外壳类型枚举与前端契约一致。"""
    unions = frontend_unions("module.ts")
    assert set(get_args(ModuleChrome)) == unions["MODULE_CHROMES"]


def test_the_module_regions_match_the_frontend_union() -> None:
    """验证模块区域枚举与前端契约一致。"""
    unions = frontend_unions("module.ts")
    assert set(get_args(ModuleRegion)) == unions["MODULE_REGIONS"]


def test_the_source_kinds_match_the_frontend_union() -> None:
    """验证绑定数据源类型集合与前端契约一致。"""
    unions = frontend_unions("binding.ts")
    assert set(SOURCE_KINDS) == unions["BINDING_SOURCE_KINDS"]


def test_the_compute_operators_match_the_frontend_union() -> None:
    """验证计算算子集合与前端契约一致。"""
    unions = frontend_unions("binding.ts")
    assert set(COMPUTE_OPS) == unions["COMPUTE_OPS"]


def test_every_config_field_uses_a_registered_control_type() -> None:
    """验证全部配置字段均使用已登记的控件类型。"""
    known = set(get_args(ConfigFieldType))
    used = {
        field["type"]
        for module in catalog_json()["modules"]
        for field in walk_config_fields(module["config_schema"])
    }
    assert used <= known


def test_every_binding_slot_uses_a_registered_data_type() -> None:
    """验证全部绑定槽均使用已登记的数据类型。"""
    known = set(get_args(BindingDataType))
    used = {
        spec["data_type"]
        for module in catalog_json()["modules"]
        for spec in walk_bindings(module["bindings"])
    }
    assert used <= known


def test_structured_configuration_fields_have_editor_help() -> None:
    """验证结构化配置字段均提供编辑说明。"""
    structured = {
        "array",
        "object",
        "json",
        "style",
        "font",
        "dashboard-ref",
        "report-template",
    }
    missing = [
        (module["type"], field["key"])
        for module in catalog_json()["modules"]
        for field in walk_config_fields(module["config_schema"])
        if field["type"] in structured and not (field.get("help") or "").strip()
    ]
    assert missing == []


def test_array_slots_declare_their_sub_slots() -> None:
    """验证数组绑定槽均声明子槽定义。"""
    empty = [
        f"{module['type']}.{spec['key']}"
        for module in catalog_json()["modules"]
        for spec in module["bindings"]
        if spec.get("is_array") and not spec.get("array_fields")
    ]
    assert empty == []


def test_the_page_head_module_pins_itself_to_the_header_region() -> None:
    """验证页头模块固定在页头区域且无绑定槽。"""
    header = next(
        module
        for module in catalog_json()["modules"]
        if module["type"] == "header"
    )
    assert header["region"] == "header"
    assert header["bindings"] == []


def test_the_twin_module_declares_the_array_slot_the_editor_needs() -> None:
    """验证三维孪生模块声明锚点数组绑定槽及子字段。"""
    twin = next(
        module
        for module in catalog_json()["modules"]
        if module["type"] == "twin-view"
    )
    anchors = next(
        spec for spec in twin["bindings"] if spec["key"] == "anchorValues"
    )
    assert anchors["is_array"] is True
    assert [item["key"] for item in anchors["array_fields"]] == ["value"]


def test_no_two_modules_claim_the_same_type() -> None:
    """验证模块清单中类型标识全局唯一。"""
    types = [module["type"] for module in catalog_json()["modules"]]
    assert sorted(types) == sorted(set(types))


def test_config_field_keys_are_unique_inside_a_module() -> None:
    """验证同一模块内配置字段键名不重复。"""
    duplicated = [
        module["type"]
        for module in catalog_json()["modules"]
        if len({field["key"] for field in module["config_schema"]})
        != len(module["config_schema"])
    ]
    assert duplicated == []


def test_the_committed_catalog_carries_both_type_legends() -> None:
    """验证清单完整包含字段类型与绑定数据类型说明表。"""
    catalog = catalog_json()
    field_docs = {row["type"] for row in catalog["field_types"]}
    data_docs = {row["type"] for row in catalog["binding_data_types"]}

    assert field_docs == set(get_args(ConfigFieldType))
    assert data_docs == set(get_args(BindingDataType))
    assert all(
        len(row["doc"]) > 10
        for row in catalog["field_types"] + catalog["binding_data_types"]
    )


def test_every_sub_editor_points_at_a_declared_config_key() -> None:
    """验证每个子编辑器均指向所属模块已声明的配置键。"""
    offenders = [
        f"{module['type']}.{module['sub_editor']['config_key']}"
        for module in catalog_json()["modules"]
        if module.get("sub_editor")
        and module["sub_editor"]["config_key"]
        not in {field["key"] for field in module["config_schema"]}
    ]
    assert offenders == []


def test_preset_ids_are_unique_inside_a_module() -> None:
    """验证同一模块内预设标识不重复。"""
    duplicated = [
        module["type"]
        for module in catalog_json()["modules"]
        if len({one["id"] for one in module.get("config_presets") or []})
        != len(module.get("config_presets") or [])
    ]
    assert duplicated == []


def test_presets_only_touch_keys_the_module_actually_has() -> None:
    """验证模块预设仅引用已声明配置键或卡片样式段。"""
    card_style = "__cardStyle"
    offenders: list[str] = []
    for module in catalog_json()["modules"]:
        known = {field["key"] for field in module["config_schema"]}
        known.add(card_style)
        for preset in module.get("config_presets") or []:
            offenders.extend(
                f"{module['type']}.{preset['id']}.{key}"
                for key in preset["config"]
                if key not in known
            )
    assert offenders == []


def frontend_chrome_keys() -> frozenset[str]:
    """读取前端契约中登记的全部外壳键名集合。"""
    text = (CONTRACTS / "chrome.ts").read_text(encoding="utf-8")
    return frozenset(_CHROME_KEY.findall(text))


def test_the_committed_catalog_carries_the_chrome_key_vocabulary() -> None:
    """验证清单中的外壳键集合与前端契约一致。"""
    catalog = catalog_json()
    keys = {row["key"] for row in catalog["chrome_keys"]}

    assert keys == frontend_chrome_keys()
    assert keys


def test_every_chrome_key_declares_the_shape_of_its_value() -> None:
    """验证每个外壳键声明合法值类型且仅枚举类型带白名单。"""
    known = set(get_args(ChromeKeyType))
    offenders = [
        row["key"]
        for row in catalog_json()["chrome_keys"]
        if row["type"] not in known
        or (row["type"] == "enum") != bool(row.get("values"))
    ]
    assert offenders == []


def test_content_keys_only_name_keys_the_module_actually_has() -> None:
    """验证模块声明的内容键均存在于自身顶层配置字段中。"""
    offenders = [
        f"{module['type']}.{key}"
        for module in catalog_json()["modules"]
        for key in module.get("content_keys") or []
        if key not in {field["key"] for field in module["config_schema"]}
    ]
    assert offenders == []


def test_regular_config_row_binding_slot_map_matches_catalog() -> None:
    """验证常规模块配置数组到绑定槽映射表与模块清单完全一致。"""
    modules = {module["type"]: module for module in catalog_json()["modules"]}
    for (module_type, cfg_key), slot_key in REGULAR_ARRAY_BINDING_SLOTS.items():
        module = modules[module_type]
        array_cfg_keys = {
            field["key"]
            for field in module["config_schema"]
            if field["type"] == "array"
        }
        array_binding_keys = {
            spec["key"] for spec in module["bindings"] if spec.get("is_array")
        }
        assert cfg_key in array_cfg_keys
        assert slot_key in array_binding_keys

    expected_regular_slots = {
        (module["type"], spec["key"])
        for module in modules.values()
        if not supports_binding_remap(module["type"])
        for spec in module["bindings"]
        if spec.get("is_array") and spec.get("is_entity_pinned")
    }
    mapped_regular_slots = {
        (module_type, slot_key)
        for (module_type, _cfg_key), slot_key in (
            REGULAR_ARRAY_BINDING_SLOTS.items()
        )
    }
    assert mapped_regular_slots == expected_regular_slots
