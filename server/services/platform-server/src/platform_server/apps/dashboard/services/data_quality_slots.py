"""提取画布节点各槽位的实体归属、展示标签、单位与精度元数据。"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, cast

from platform_server.apps.dashboard.models import DashboardNode
from platform_server.apps.dashboard.services.binding_rows import (
    resolve_twin2d_binding_rows,
    resolve_twin3d_binding_rows,
)

MAX_PRECISION = 8  # 允许的最大小数位数
_CONFIG_ARRAY_KEYS = (  # 常见数组配置键
    "cells",
    "series",
    "items",
    "metrics",
    "gauges",
)


@dataclass(frozen=True)
class SlotMeta:
    """记录单个槽位的实体归属、展示标签、单位与默认小数位数。"""

    entity_id: str | None
    entity_label: str | None
    slot_label: str
    unit: str | None
    precision: int | None = None


def parse_precision(value: object) -> int | None:
    """解析合法小数位数（0..8），其余返回 None。Args: value。"""
    if (
        isinstance(value, int)
        and not isinstance(value, bool)
        and 0 <= value <= MAX_PRECISION
    ):
        return value
    return None


def _twin2d_slot_formats(
    node: DashboardNode,
) -> dict[str, tuple[str | None, int | None]]:
    """提取 2D 孪生节点各槽位声明的显示单位与精度。Args: node。"""
    scene = (node.config_json or {}).get("twin2d")
    if not isinstance(scene, dict):
        return {}
    typed_scene = cast(dict[str, Any], scene)
    style_formats: dict[tuple[str, str], tuple[str | None, int | None]] = {}
    for style in cast(list[object], typed_scene.get("styles") or []):
        if not isinstance(style, dict):
            continue
        style_map = cast(dict[str, Any], style)
        style_id = str(style_map.get("id") or "")
        for slot in cast(list[object], style_map.get("slots") or []):
            if not isinstance(slot, dict):
                continue
            slot_map = cast(dict[str, Any], slot)
            key = str(slot_map.get("key") or "")
            unit = str(slot_map.get("unit") or "").strip() or None
            precision = parse_precision(
                slot_map.get("precision", slot_map.get("decimals"))
            )
            if key and (unit is not None or precision is not None):
                style_formats[(style_id, key)] = (unit, precision)
    formats: dict[str, tuple[str | None, int | None]] = {}
    table = resolve_twin2d_binding_rows(typed_scene)
    node_styles = {
        str(cast(dict[str, Any], entry).get("id") or ""): str(
            cast(dict[str, Any], entry).get("styleId") or ""
        )
        for entry in cast(list[object], typed_scene.get("nodes") or [])
        if isinstance(entry, dict)
    }
    for row in table.rows:
        style_id = node_styles.get(row.entity_id, "")
        if (style_id, row.entity_slot) in style_formats:
            for sub_slot in row.sub_slots:
                formats[f"{row.slot_key}[{row.index}].{sub_slot}"] = (
                    style_formats[(style_id, row.entity_slot)]
                )
    return formats


def _config_array_slot_meta(
    config: Mapping[str, Any],
) -> dict[str, SlotMeta]:
    """从常规模块数组配置（cells/series/items 等）提取槽位标签、单位与精度。

    Args: config。
    """
    fallback_unit = str(config.get("unit") or "").strip() or None
    fallback_precision = parse_precision(
        config.get("precision", config.get("decimals"))
    )
    result: dict[str, SlotMeta] = {}
    for array_key in _CONFIG_ARRAY_KEYS:
        raw_items = config.get(array_key)
        if not isinstance(raw_items, list):
            continue
        for index, raw_entry in enumerate(cast(list[object], raw_items)):
            if not isinstance(raw_entry, dict):
                continue
            entry = cast(dict[str, Any], raw_entry)
            label = str(
                entry.get("label")
                or entry.get("name")
                or entry.get("title")
                or f"{array_key}[{index}]"
            )
            unit = str(entry.get("unit") or "").strip() or fallback_unit
            precision = parse_precision(
                entry.get("precision", entry.get("decimals"))
            )
            slot_meta = SlotMeta(
                entity_id=None,
                entity_label=label,
                slot_label=label,
                unit=unit,
                precision=(
                    precision if precision is not None else fallback_precision
                ),
            )
            result[f"{array_key}[{index}].value"] = slot_meta
    if fallback_unit is not None or fallback_precision is not None:
        result.setdefault(
            "value",
            SlotMeta(
                entity_id=None,
                entity_label=None,
                slot_label="value",
                unit=fallback_unit,
                precision=fallback_precision,
            ),
        )
    return result


def slot_meta_map(node: DashboardNode) -> dict[str, SlotMeta]:
    """构建节点 field_key 到实体、标签、单位与精度的元数据索引。Args: node。"""
    config = node.config_json or {}
    if node.module_type == "twin-2d-view" and isinstance(
        config.get("twin2d"), dict
    ):
        formats = _twin2d_slot_formats(node)
        table = resolve_twin2d_binding_rows(
            cast(dict[str, Any], config["twin2d"])
        )
        mapping: dict[str, SlotMeta] = {}
        for row in table.rows:
            for sub_slot in row.sub_slots:
                key = f"{row.slot_key}[{row.index}].{sub_slot}"
                unit, precision = formats.get(key, (None, None))
                mapping[key] = SlotMeta(
                    entity_id=(
                        f"{row.entity_id}::{row.entity_slot}"
                        if row.entity_slot
                        else row.entity_id
                    ),
                    entity_label=row.label,
                    slot_label=row.entity_slot or sub_slot,
                    unit=unit,
                    precision=precision,
                )
        return mapping
    if node.module_type == "twin-view" and isinstance(config.get("twin"), dict):
        table = resolve_twin3d_binding_rows(
            cast(dict[str, Any], config["twin"])
        )
        mapping_3d: dict[str, SlotMeta] = {}
        for row in table.rows:
            for sub_slot in row.sub_slots:
                key = f"{row.slot_key}[{row.index}].{sub_slot}"
                mapping_3d[key] = SlotMeta(
                    entity_id=(
                        f"{row.entity_id}::{row.entity_slot}"
                        if row.entity_slot
                        else row.entity_id
                    ),
                    entity_label=row.label,
                    slot_label=row.entity_slot or sub_slot,
                    unit=None,
                )
        return mapping_3d
    return _config_array_slot_meta(config)
