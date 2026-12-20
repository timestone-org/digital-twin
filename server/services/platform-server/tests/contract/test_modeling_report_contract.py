"""验证结果面节点详情顶层字段与报告块花名册契约。"""

import json
from pathlib import Path

from platform_server.apps.modeling.operators import reporting
from platform_server.apps.modeling.schemas import NodeRunOut

SPEC = Path(__file__).resolve().parents[2] / "openapi.json"  # 开放接口契约文档

NODE_RUN_KEYS = {  # 节点详情响应顶层字段集合
    "node_id",
    "operator",
    "alias",
    "ordinal",
    "status",
    "duration_ms",
    "has_preview",
    "error_text",
    "preview",
    "is_preview_truncated",
    "exported_ports",
    "report",
    "fitted",
}

EXPECTED_KINDS = (  # 报告块类型名单
    "rows",
    "columns",
    "cells",
    "fits",
    "bins",
    "axis",
    "breakdown",
    "structure",
)

# 报告分区顺序名单
EXPECTED_ZONES = ("step", "stats", "charts", "formula", "table")


def _schema(name: str) -> dict[str, object]:
    """提取 OpenAPI 契约中指定模型的 schema。Args: name。"""
    spec = json.loads(SPEC.read_text(encoding="utf-8"))
    schemas = spec["components"]["schemas"]
    found = schemas[name]
    assert isinstance(found, dict)
    return found


def test_the_node_detail_has_exactly_these_top_level_keys() -> None:
    """验证节点详情模型顶层字段集合与约定一致。"""
    assert set(NodeRunOut.model_fields) == NODE_RUN_KEYS


def test_the_exported_spec_matches_the_model() -> None:
    """验证导出的 OpenAPI 文档与节点详情模型字段同步。"""
    properties = _schema("NodeRunOut")["properties"]
    assert isinstance(properties, dict)
    assert set(properties) == NODE_RUN_KEYS


def test_the_block_kind_roster_is_the_one_we_wrote_down() -> None:
    """验证报告块类型名单与约定集合一致。"""
    assert reporting.BLOCK_KINDS == EXPECTED_KINDS


def test_the_zone_roster_keeps_its_declared_order() -> None:
    """验证报告分区名单保持约定展示顺序。"""
    assert reporting.ZONES == EXPECTED_ZONES


def test_every_kind_on_the_roster_has_a_constructor() -> None:
    """验证每种报告块类型均提供对应构造函数。"""
    for kind in reporting.BLOCK_KINDS:
        assert callable(getattr(reporting, f"{kind}_block"))


def test_the_tiers_are_three_and_only_three() -> None:
    """验证报告降档层级仅包含约定的三个档位。"""
    tiers = (
        reporting.TIER_SCALAR,
        reporting.TIER_SMALL,
        reporting.TIER_LARGE,
    )
    assert tiers == (0, 1, 2)
