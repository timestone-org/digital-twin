"""回归测试：assets ORM CHECK 与迁移一致且 render-dashboard 清理计时器。"""

from __future__ import annotations

from pathlib import Path

from sqlalchemy import CheckConstraint
from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateTable

from platform_server.apps.assets.models.asset import Asset
from platform_server.apps.assets.models.asset_effect import AssetModelEffect
from platform_server.apps.assets.models.asset_variant import AssetModelVariant
from platform_server.apps.assets.models.base import Base
from platform_server.apps.assets.models.effect_plugin import (
    EffectPlugin,
    EffectPluginVersion,
)

# 仪表盘渲染脚本路径
RENDER_SCRIPT = (
    Path(__file__).resolve().parents[2] / "nodetools" / "render-dashboard.mjs"
)


def _check_names(model: type[Base]) -> set[str]:
    """提取模型表定义的 CHECK 约束名称集合。

    Args: model。
    """
    return {
        str(constraint.name)
        for constraint in model.__table__.constraints
        if isinstance(constraint, CheckConstraint)
    }


def test_assets_orm_checks_match_migrations() -> None:
    """验证素材相关 ORM 表的 CHECK 约束名称与数量与迁移一致。"""
    assert _check_names(Asset) == {
        "assets_kind_known",
        "assets_name_nonempty",
        "assets_size_positive",
    }
    assert _check_names(AssetModelVariant) == {
        "asset_model_variants_variant_known",
        "asset_model_variants_status_known",
        "asset_model_variants_size_positive",
    }
    assert _check_names(AssetModelEffect) == {
        "ck_asset_model_effects_name_nonempty",
        "ck_asset_model_effects_size_positive",
        "ck_asset_model_effects_version_positive",
    }
    assert _check_names(EffectPlugin) == {
        "ck_effect_plugins_name_nonempty",
        "ck_effect_plugins_category_valid",
        "ck_effect_plugins_source_valid",
        "ck_effect_plugins_runtime_valid",
        "ck_effect_plugins_status_valid",
    }
    assert _check_names(EffectPluginVersion) == {
        "ck_effect_plugin_versions_api_positive",
        "ck_effect_plugin_versions_size_nonneg",
        "ck_effect_plugin_versions_runtime_valid",
        "ck_effect_plugin_versions_status_valid",
    }

    dialect = postgresql.dialect()
    for model in (
        Asset,
        AssetModelVariant,
        AssetModelEffect,
        EffectPlugin,
        EffectPluginVersion,
    ):
        ddl = str(CreateTable(model.__table__).compile(dialect=dialect))
        assert "ck_effect_plugins_ck_" not in ddl
        assert "ck_assets_assets_" not in ddl
        assert "ck_asset_model_effects_asset_model_effects_" not in ddl
        assert "ck_asset_model_variants_asset_model_variants_" not in ddl


def test_render_dashboard_clears_sample_delivery_timeout() -> None:
    """验证仪表盘渲染脚本在结束时清理采样等待计时器。"""
    source = RENDER_SCRIPT.read_text(encoding="utf-8")
    assert "clearTimeout(sampleTimer)" in source
    assert "sampleTimer = setTimeout(resolve, 1500)" in source
