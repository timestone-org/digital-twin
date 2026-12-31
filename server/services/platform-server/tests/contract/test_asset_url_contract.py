"""验证前后端素材类型、引用前缀与对象键生成契约一致。"""

import re
import uuid
from pathlib import Path

import pytest

from platform_server.apps.assets import keys
from platform_server.apps.assets.kinds import ASSET_KINDS
from platform_server.apps.assets.refs import ASSET_REF_PREFIX

ROOT = Path(__file__).resolve().parents[5]  # 仓库根目录
# 前端素材契约文件路径
ASSET_TS = ROOT / "web" / "packages" / "contracts" / "src" / "asset.ts"

# 样例素材标识符
SAMPLE_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000001")

# 对象键构造表达式匹配模式
_BUILDER = re.compile(
    r"(?P<kind>[a-z]+):\s*\(id\)\s*=>\s*`(?P<template>[^`]+)`"
)
# 素材类型联合声明匹配模式
_KINDS = re.compile(r"ASSET_KINDS = \[(?P<body>[^\]]*)\] as const", re.DOTALL)
_MEMBER = re.compile(r"'([^']+)'")  # 字符串字面量成员匹配模式
_PREFIX = re.compile(r"ASSET_REF_PREFIX = '(?P<value>[^']+)'")  # 引用前缀模式


def frontend_source() -> str:
    """读取前端素材契约文件全文。"""
    return ASSET_TS.read_text(encoding="utf-8")


def frontend_keys() -> dict[str, str]:
    """生成前端契约中各类素材的样例对象键映射。"""
    return {
        match.group("kind"): match.group("template").replace(
            "${id}", str(SAMPLE_ID)
        )
        for match in _BUILDER.finditer(frontend_source())
    }


def test_the_frontend_contract_file_is_where_we_think_it_is() -> None:
    """验证前端素材契约文件存在且包含对象键函数。"""
    assert ASSET_TS.exists()
    assert "assetObjectKey" in frontend_source()


def test_both_sides_know_the_same_kinds() -> None:
    """验证前后端声明的素材类型集合一致。"""
    matched = _KINDS.search(frontend_source())
    assert matched is not None
    assert set(_MEMBER.findall(matched.group("body"))) == set(ASSET_KINDS)


def test_both_sides_use_the_same_reference_prefix() -> None:
    """验证前后端使用相同的素材引用前缀。"""
    matched = _PREFIX.search(frontend_source())
    assert matched is not None
    assert matched.group("value") == ASSET_REF_PREFIX


@pytest.mark.parametrize("kind", ASSET_KINDS)
def test_every_kind_builds_the_same_object_key_on_both_sides(
    kind: str,
) -> None:
    """验证指定素材类型在前后端生成相同的对象键。Args: kind。"""
    assert frontend_keys()[kind] == keys.object_key(kind, SAMPLE_ID)


def test_the_frontend_covers_every_kind_the_backend_mints() -> None:
    """验证前端覆盖后端定义的全部素材类型。"""
    assert set(frontend_keys()) == set(ASSET_KINDS)


def test_model_effect_object_key_matches_on_both_sides() -> None:
    """验证模型效果对象键生成规则在前后端一致。"""
    effect_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000002")
    matched = re.search(
        r"function modelEffectObjectKey\([^)]*\):"
        r"\s*string\s*\{\s*return\s*`([^`]+)`",
        frontend_source(),
    )
    assert matched is not None
    rendered = (
        matched.group(1)
        .replace("${assetId}", str(SAMPLE_ID))
        .replace("${effectId}", str(effect_id))
    )
    assert rendered == keys.model_effect_key(SAMPLE_ID, effect_id)


def test_effect_plugin_public_prefix_matches_on_both_sides() -> None:
    """验证效果插件公开路径前缀在前后端一致。"""
    matched = re.search(
        r"function effectPluginPublicPrefix\([^)]*\):"
        r"\s*string\s*\{\s*return\s*`([^`]+)`",
        frontend_source(),
    )
    assert matched is not None
    rendered = (
        matched.group(1)
        .replace("${pluginId}", str(SAMPLE_ID))
        .replace("${version}", "1.2.3")
    )
    assert rendered == keys.effect_plugin_public_prefix(SAMPLE_ID, "1.2.3")
