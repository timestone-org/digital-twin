"""模型特效包 Schema 校验、清单提取与对象键单测。"""

import uuid

import pytest
from pydantic import ValidationError

from platform_server.apps.assets import keys
from platform_server.apps.assets.errors import ModelEffectInvalid
from platform_server.apps.assets.schemas.effect import (
    ModelEffectDefinitionIn,
    extract_manifest,
)
from platform_server.apps.assets.services import model_effect


def _sample_variables() -> list[dict[str, object]]:
    """构造示例特效变量配置。"""
    return [
        {
            "key": "fanFrequency",
            "label": "送风机频率",
            "unit": "Hz",
            "kind": "number",
            "defaultValue": 45,
            "min": 0,
            "max": 60,
            "step": 1,
        },
        {
            "key": "faultState",
            "label": "运行故障",
            "kind": "boolean",
            "defaultValue": False,
        },
    ]


def _sample_definition() -> dict[str, object]:
    """构造示例模型特效定义。"""
    return {
        "schemaVersion": 1,
        "name": "AHU-01 全息气流特效",
        "description": "空调机组流体风道与热力学特效",
        "variables": _sample_variables(),
        "themes": [
            {"key": "cyber", "label": "赛博工业蓝", "swatch": "#00d2ff"},
            {"key": "titanium", "label": "航天钛银灰", "swatch": "#8fb2d9"},
        ],
        "xray": {"shellNodeNames": ["Cabinet_Housing"], "shellOpacity": 0.16},
        "layers": [
            {
                "key": "airflow",
                "label": "3D 流体风道",
                "kind": "airflow",
                "defaultEnabled": True,
            },
            {
                "key": "thermal",
                "label": "冷热加湿热力学",
                "kind": "thermal",
                "defaultEnabled": True,
            },
        ],
        "cameraPresets": [
            {
                "key": "hero",
                "label": "全景展示",
                "position": [0.0, 4.8, 12.6],
                "target": [0.0, 2.2, 0.0],
                "fov": 42.0,
            }
        ],
    }


def test_extract_manifest_reads_all_sections() -> None:
    """验证清单提取涵盖全部特效定义段落。"""
    definition = ModelEffectDefinitionIn.model_validate(_sample_definition())
    manifest = extract_manifest(definition)
    assert [v.key for v in manifest.variables] == ["fanFrequency", "faultState"]
    assert [t.key for t in manifest.themes] == ["cyber", "titanium"]
    assert [layer.key for layer in manifest.layers] == ["airflow", "thermal"]
    assert manifest.has_xray is True
    assert len(manifest.camera_presets) == 1
    assert manifest.camera_presets[0].key == "hero"


def test_duplicate_variable_keys_are_rejected() -> None:
    """验证重复的变量标识会被拒绝。"""
    raw = _sample_definition()
    raw["variables"] = [
        {"key": "dup", "label": "变量1"},
        {"key": "dup", "label": "变量2"},
    ]
    with pytest.raises(ValidationError, match="变量标识重复"):
        ModelEffectDefinitionIn.model_validate(raw)


def test_model_effect_key_lives_under_public_model_prefix() -> None:
    """验证模型特效对象键位于公开模型前缀下。"""
    asset_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000001")
    effect_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000002")
    obj_key = keys.model_effect_key(asset_id, effect_id)
    assert obj_key == f"models/{asset_id}/effects/{effect_id}.json"
    assert keys.is_public(obj_key)
    assert obj_key.startswith(keys.owned_prefix("model", asset_id))


def test_extract_manifest_parses_scenarios_and_rejects_bad_operator() -> None:
    """验证场景清单解析并拒绝非法比较符。"""
    raw = _sample_definition()
    raw["scenarios"] = [
        {
            "key": "cooling",
            "label": "表冷制冷",
            "color": "#00d8ff",
            "description": "冷水阀开启降温",
            "all": [{"var": "fanFrequency", "op": "gt", "value": 5}],
            "any": [{"var": "coolingValve", "op": "gte", "value": 10}],
            "layerOverrides": {"thermal": True, "airflow": True},
            "presetValues": {"fanFrequency": 45, "coolingValve": 60},
        }
    ]
    definition = ModelEffectDefinitionIn.model_validate(raw)
    assert definition.scenarios[0].layer_overrides == {
        "thermal": True,
        "airflow": True,
    }
    assert definition.scenarios[0].all_of[0].op == "gt"
    assert definition.scenarios[0].any_of[0].op == "gte"
    manifest = extract_manifest(definition)
    assert len(manifest.scenarios) == 1
    sc = manifest.scenarios[0]
    assert sc.key == "cooling"
    assert sc.label == "表冷制冷"
    assert sc.color == "#00d8ff"
    assert sc.description == "冷水阀开启降温"
    assert sc.preset_values == {"fanFrequency": 45.0, "coolingValve": 60.0}

    bad = _sample_definition()
    bad["scenarios"] = [
        {
            "key": "bad",
            "label": "非法比较符",
            "all": [{"var": "fanFrequency", "op": "neq", "value": 0}],
        }
    ]
    with pytest.raises(ValidationError):
        ModelEffectDefinitionIn.model_validate(bad)


def test_serialize_definition_rejects_oversized_payload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证超出体积上限的特效定义会被拒绝序列化。

    Args: monkeypatch。
    """
    definition = ModelEffectDefinitionIn.model_validate(_sample_definition())
    monkeypatch.setattr(model_effect, "MAX_EFFECT_BYTES", 32)
    with pytest.raises(ModelEffectInvalid, match="2 MiB"):
        model_effect._serialize_definition(definition)
