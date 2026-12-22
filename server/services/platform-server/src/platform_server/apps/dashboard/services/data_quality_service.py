"""提供全屏数据质量与经变换、单位、精度格式化后的最终显示值对照服务（DT-12）。"""

from __future__ import annotations

import math
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, cast

from pydantic import JsonValue
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from platform_server.apps.collect.services import history_service
from platform_server.apps.collect.services.point_catalog import (
    PointSpec,
    read_point_specs,
)
from platform_server.apps.dashboard.models import (
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.batch_bindings import (
    DataQualityIn,
    DataQualityItemOut,
    DataQualityOut,
    DataQualityState,
    DataQualitySummaryOut,
)
from platform_server.apps.dashboard.services.binding_rows import (
    resolve_twin2d_binding_rows,
    resolve_twin3d_binding_rows,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    require_dashboard,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
)
from platform_server.apps.dataset.services import record_read

_GOOD_QUALITIES = frozenset({"good", "ok"})  # 正常质量字面量集合
_DATASET_KEY_PARTS = 3  # 台账键标准分段数
_STALE_TOLERANCE_MS = 60_000  # 聚合台账陈旧容差毫秒数
_MAX_PRECISION = 8  # 允许的最大小数位数
_MIN_BINARY_INPUTS = 2  # 二元派生公式最少输入项数
_CONFIG_ARRAY_KEYS = (  # 常见数组配置键
    "cells",
    "series",
    "items",
    "metrics",
    "gauges",
)


@dataclass(frozen=True)
class _SlotMeta:
    """记录单个槽位的实体归属、展示标签、单位与默认小数位数。"""

    entity_id: str | None
    entity_label: str | None
    slot_label: str
    unit: str | None
    precision: int | None = None


@dataclass(frozen=True)
class _ReadingOutcome:
    """记录单条绑定原始读取阶段的状态、来源引用与原始读数。"""

    state: DataQualityState
    sample_source: str
    source_ref: str | None = None
    quality: str | None = None
    ts_text: str | None = None
    raw_value: JsonValue | None = None
    unit: str | None = None


@dataclass(frozen=True)
class _QualityContext:
    """汇总整屏数据质检的权限、缓存与模拟样本上下文。"""

    sample_values: Mapping[str, JsonValue]
    point_specs: Mapping[str, PointSpec]
    history_source: history_service.HistorySource | None
    dataset_cache: dict[str, record_read.LatestByCode | None]
    can_view_collect: bool
    can_view_dataset: bool
    now_ms: int


def _as_float(value: object) -> float | None:
    """将有限非布尔数值转为浮点数，否则返回 None。Args: value。"""
    if (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
    ):
        return float(value)
    if isinstance(value, str) and value.strip():
        try:
            parsed = float(value.strip())
        except ValueError:
            return None
        return parsed if math.isfinite(parsed) else None
    return None


def _as_precision(value: object) -> int | None:
    """解析合法小数位数（0..8），其余返回 None。Args: value。"""
    if (
        isinstance(value, int)
        and not isinstance(value, bool)
        and 0 <= value <= _MAX_PRECISION
    ):
        return value
    return None


def apply_binding_transform(
    value: object, transform: Mapping[str, Any] | None
) -> tuple[object, int | None]:
    """按前端 runtime 同口径对原始数值应用缩放、偏移与舍入变换。

    Args: value, transform。
    """
    if transform is None:
        return value, None
    precision = _as_precision(transform.get("round"))
    number = _as_float(value)
    if number is None:
        return value, precision
    scale = _as_float(transform.get("scale"))
    offset = _as_float(transform.get("offset"))
    scaled = number * (1.0 if scale is None else scale) + (
        0.0 if offset is None else offset
    )
    if precision is not None:
        return round(scaled, precision), precision
    return scaled, None


def format_display_text(
    value: object, unit: str | None, precision: int | None
) -> str | None:
    """将变换后的值按精度与单位格式化为最终展示文本，空值保留 None。

    Args: value, unit, precision。
    """
    if value is None:
        return None
    if isinstance(value, bool):
        text = "true" if value else "false"
    elif isinstance(value, (int, float)):
        text = (
            f"{value:.{precision}f}"
            if precision is not None
            else (
                str(int(value))
                if isinstance(value, float) and value.is_integer()
                else str(value)
            )
        )
    else:
        text = str(value)
    return f"{text} {unit}".strip() if unit else text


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
            precision = _as_precision(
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
) -> dict[str, _SlotMeta]:
    """从常规模块数组配置（cells/series/items 等）提取槽位标签、单位与精度。

    Args: config。
    """
    fallback_unit = str(config.get("unit") or "").strip() or None
    fallback_precision = _as_precision(
        config.get("precision", config.get("decimals"))
    )
    result: dict[str, _SlotMeta] = {}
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
            precision = _as_precision(
                entry.get("precision", entry.get("decimals"))
            )
            slot_meta = _SlotMeta(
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
            _SlotMeta(
                entity_id=None,
                entity_label=None,
                slot_label="value",
                unit=fallback_unit,
                precision=fallback_precision,
            ),
        )
    return result


def _slot_meta_map(node: DashboardNode) -> dict[str, _SlotMeta]:
    """构建节点 field_key 到实体、标签、单位与精度的元数据索引。Args: node。"""
    config = node.config_json or {}
    if node.module_type == "twin-2d-view" and isinstance(
        config.get("twin2d"), dict
    ):
        formats = _twin2d_slot_formats(node)
        table = resolve_twin2d_binding_rows(
            cast(dict[str, Any], config["twin2d"])
        )
        mapping: dict[str, _SlotMeta] = {}
        for row in table.rows:
            for sub_slot in row.sub_slots:
                key = f"{row.slot_key}[{row.index}].{sub_slot}"
                unit, precision = formats.get(key, (None, None))
                mapping[key] = _SlotMeta(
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
        mapping_3d: dict[str, _SlotMeta] = {}
        for row in table.rows:
            for sub_slot in row.sub_slots:
                key = f"{row.slot_key}[{row.index}].{sub_slot}"
                mapping_3d[key] = _SlotMeta(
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


def _eval_computed(
    compute_json: Mapping[str, Any], resolved_values: Mapping[str, object]
) -> object:
    """按派生绑定公式基于同节点已求值槽位计算结果。

    Args: compute_json, resolved_values。
    """
    operator = str(compute_json.get("op") or "")
    raw_inputs = compute_json.get("inputs")
    if not isinstance(raw_inputs, list):
        return None
    numbers = [
        number
        for key in cast(list[object], raw_inputs)
        if isinstance(key, str)
        and (number := _as_float(resolved_values.get(key))) is not None
    ]
    if not numbers:
        return None
    reducers = {
        "sum": sum(numbers),
        "avg": sum(numbers) / len(numbers),
        "min": min(numbers),
        "max": max(numbers),
    }
    if operator in reducers:
        return reducers[operator]
    if operator == "diff" and len(numbers) >= _MIN_BINARY_INPUTS:
        return numbers[0] - numbers[1]
    if (
        operator == "ratio"
        and len(numbers) >= _MIN_BINARY_INPUTS
        and numbers[1] != 0
    ):
        return numbers[0] / numbers[1]
    return numbers[0]


async def _fetch_point_sample(
    history_source: history_service.HistorySource | None, node_key: str
) -> tuple[DataQualityState, JsonValue | None, str | None, str | None]:
    """读取单点最近归档样本并判定质量状态。Args: history_source, node_key。"""
    if history_source is None:
        return "no_sample", None, None, None
    try:
        point = await history_service.latest_record(history_source, node_key)
    except (AppError, SQLAlchemyError, ValueError):
        return "invalid_source", None, None, None
    if point is None:
        return "no_sample", None, None, None
    quality = str(point.quality)
    is_bad = (
        quality.strip() != "" and quality.strip().lower() not in _GOOD_QUALITIES
    )
    return (
        "bad_quality" if is_bad else "ok",
        cast(JsonValue, point.value),
        quality,
        point.ts.isoformat(),
    )


async def _eval_dataset_sample(
    session: AsyncSession,
    cache: dict[str, record_read.LatestByCode | None],
    dataset_key: str,
    now_ms: int,
) -> tuple[DataQualityState, JsonValue | None, str | None]:
    """读取并评估单条台账绑定的最新值与陈旧状态。

    Args: session, cache, dataset_key, now_ms。
    """
    parts = dataset_key.split(":")
    if (
        len(parts) != _DATASET_KEY_PARTS
        or parts[0] != "ds"
        or not parts[1].strip()
        or not parts[2].strip()
    ):
        return "invalid_source", None, None
    code, column = parts[1].strip(), parts[2].strip()
    if code not in cache:
        try:
            cache[code] = await record_read.read_latest_by_code(
                session, code=code
            )
        except (AppError, SQLAlchemyError):
            cache[code] = None
    latest = cache[code]
    if latest is None or column not in latest.column_keys:
        return "invalid_source", None, None
    raw_value = latest.values.get(column)
    if raw_value is None and latest.computed:
        raw_value = latest.computed.get(column)
    if latest.ts is None or raw_value is None:
        return "no_sample", None, None
    ts_ms = int(latest.ts.timestamp() * 1000)
    is_stale = latest.collect_mode == "aggregate" and (
        not latest.is_enabled
        or now_ms > ts_ms + latest.collect_interval_ms * 2 + _STALE_TOLERANCE_MS
    )
    return (
        "stale" if is_stale else "ok",
        cast(JsonValue, raw_value),
        latest.ts.isoformat(),
    )


def _node_title(node: DashboardNode) -> str:
    """提取画布节点的可读标题用于质检报表展示。Args: node。"""
    config = node.config_json or {}
    title = config.get("title") or config.get("label") or node.client_key
    return str(title) if title else str(node.id)


async def _read_point_binding(
    binding: DashboardBinding,
    default_unit: str | None,
    quality_context: _QualityContext,
) -> _ReadingOutcome:
    """按权限隔离口径读取点位或归档绑定样本。

    Args: binding, default_unit, quality_context。
    """
    kind = binding.source_kind
    detail = binding.detail_json or {}
    source_ref = (
        str(detail.get("node_key") or "")
        if kind == "archive"
        else binding.node_key
    ) or None
    sample_source = "latest_archive" if kind == "opcua" else "archive"
    if source_ref and source_ref in quality_context.sample_values:
        return _ReadingOutcome(
            state="simulated",
            sample_source="simulated",
            source_ref=source_ref,
            raw_value=quality_context.sample_values[source_ref],
            unit=default_unit,
        )
    if not quality_context.can_view_collect:
        return _ReadingOutcome(
            state="permission_denied",
            sample_source=sample_source,
            source_ref=source_ref,
            unit=default_unit,
        )
    if not source_ref:
        return _ReadingOutcome(
            state="invalid_source",
            sample_source=sample_source,
            unit=default_unit,
        )
    state, raw_value, quality, ts_text = await _fetch_point_sample(
        quality_context.history_source, source_ref
    )
    unit = default_unit
    if not unit and source_ref in quality_context.point_specs:
        unit = quality_context.point_specs[source_ref].unit or None
    return _ReadingOutcome(
        state=state,
        sample_source=sample_source,
        source_ref=source_ref,
        quality=quality,
        ts_text=ts_text,
        raw_value=raw_value,
        unit=unit,
    )


async def _read_dataset_binding(
    session: AsyncSession,
    binding: DashboardBinding,
    default_unit: str | None,
    quality_context: _QualityContext,
) -> _ReadingOutcome:
    """按权限隔离口径读取台账绑定样本。

    Args: session, binding, default_unit, quality_context。
    """
    detail = binding.detail_json or {}
    source_ref = str(detail.get("dataset_key") or "") or None
    if source_ref and source_ref in quality_context.sample_values:
        return _ReadingOutcome(
            state="simulated",
            sample_source="simulated",
            source_ref=source_ref,
            raw_value=quality_context.sample_values[source_ref],
            unit=default_unit,
        )
    if not quality_context.can_view_dataset:
        return _ReadingOutcome(
            state="permission_denied",
            sample_source="dataset",
            source_ref=source_ref,
            unit=default_unit,
        )
    if not source_ref:
        return _ReadingOutcome(
            state="invalid_source",
            sample_source="dataset",
            unit=default_unit,
        )
    state, raw_value, ts_text = await _eval_dataset_sample(
        session,
        quality_context.dataset_cache,
        source_ref,
        quality_context.now_ms,
    )
    return _ReadingOutcome(
        state=state,
        sample_source="dataset",
        source_ref=source_ref,
        ts_text=ts_text,
        raw_value=raw_value,
        unit=default_unit,
    )


async def _read_binding_outcome(
    session: AsyncSession,
    binding: DashboardBinding,
    meta: _SlotMeta,
    quality_context: _QualityContext,
    resolved_by_slot: Mapping[str, object],
) -> _ReadingOutcome:
    """分派不同绑定来源并产出标准化的原始读数结果。

    Args: session, binding, meta, quality_context, resolved_by_slot。
    """
    kind = binding.source_kind
    if kind in {"opcua", "archive"}:
        return await _read_point_binding(binding, meta.unit, quality_context)
    if kind == "dataset":
        return await _read_dataset_binding(
            session, binding, meta.unit, quality_context
        )
    if kind == "static":
        return _ReadingOutcome(
            state="static",
            sample_source="static",
            raw_value=cast(JsonValue, binding.static_value_json),
            unit=meta.unit,
        )
    computed = _eval_computed(binding.compute_json or {}, resolved_by_slot)
    return _ReadingOutcome(
        state="computed" if computed is not None else "no_sample",
        sample_source="computed",
        raw_value=cast(JsonValue, computed),
        unit=meta.unit,
    )


async def _evaluate_binding_item(
    session: AsyncSession,
    node: DashboardNode,
    binding: DashboardBinding,
    meta: _SlotMeta,
    quality_context: _QualityContext,
    resolved_by_slot: Mapping[str, object],
) -> DataQualityItemOut:
    """评估单条绑定并输出原始值、变换值与格式化显示文本。

    Args: session, node, binding, meta, quality_context, resolved_by_slot。
    """
    outcome = await _read_binding_outcome(
        session, binding, meta, quality_context, resolved_by_slot
    )
    transformed, transform_precision = apply_binding_transform(
        outcome.raw_value, binding.transform_json
    )
    precision = (
        transform_precision
        if transform_precision is not None
        else meta.precision
    )
    is_masked = outcome.state in {
        "permission_denied",
        "no_sample",
        "invalid_source",
    }
    display_text = (
        None
        if is_masked
        else format_display_text(transformed, outcome.unit, precision)
    )
    is_denied = outcome.state == "permission_denied"
    return DataQualityItemOut(
        node_id=node.id,
        module_type=node.module_type,
        node_title=_node_title(node),
        entity_id=meta.entity_id,
        entity_label=meta.entity_label,
        field_key=binding.field_key,
        slot_label=meta.slot_label,
        source_kind=binding.source_kind,
        source_ref=outcome.source_ref,
        sample_source=outcome.sample_source,
        is_realtime=False,
        state=outcome.state,
        quality=outcome.quality,
        ts=outcome.ts_text,
        raw_value=None if is_denied else outcome.raw_value,
        transformed_value=(None if is_denied else cast(JsonValue, transformed)),
        transform_json=binding.transform_json,
        unit=outcome.unit,
        precision=precision,
        display_text=display_text,
    )


def _matches_entity_filter(entity_id: str | None, wanted: str | None) -> bool:
    """判断槽位实体标识是否命中请求过滤条件。Args: entity_id, wanted。"""
    if wanted is None:
        return True
    if not entity_id:
        return False
    return entity_id == wanted or entity_id.startswith(f"{wanted}::")


def _summarize_items(
    items: Sequence[DataQualityItemOut],
) -> DataQualitySummaryOut:
    """汇总全部质检条目的各状态数量统计。Args: items。"""
    counts: dict[str, int] = {
        "ok": 0,
        "stale": 0,
        "bad_quality": 0,
        "no_sample": 0,
        "static": 0,
        "computed": 0,
        "simulated": 0,
        "unbound": 0,
        "permission_denied": 0,
        "invalid_source": 0,
    }
    for item in items:
        counts[item.state] = counts.get(item.state, 0) + 1
    return DataQualitySummaryOut(total=len(items), **counts)


async def _inspect_node_items(
    session: AsyncSession,
    node: DashboardNode,
    state: DashboardState,
    payload: DataQualityIn,
    quality_context: _QualityContext,
) -> list[DataQualityItemOut]:
    """收集单个节点下的全部已绑定及可选未绑定槽位质检条目。

    Args: session, node, state, payload, quality_context。
    """
    meta_map = _slot_meta_map(node)
    default_unit = (
        str((node.config_json or {}).get("unit") or "").strip() or None
    )
    default_precision = _as_precision(
        (node.config_json or {}).get(
            "precision", (node.config_json or {}).get("decimals")
        )
    )
    bindings = sorted(
        state.bindings_of(node.id),
        key=lambda binding: (
            binding.source_kind == "computed",
            binding.field_key,
        ),
    )
    resolved_by_slot: dict[str, object] = {}
    bound_keys: set[str] = set()
    items: list[DataQualityItemOut] = []
    for binding in bindings:
        bound_keys.add(binding.field_key)
        meta = meta_map.get(
            binding.field_key,
            _SlotMeta(
                entity_id=None,
                entity_label=None,
                slot_label=binding.field_key,
                unit=default_unit,
                precision=default_precision,
            ),
        )
        if not _matches_entity_filter(meta.entity_id, payload.entity_id):
            continue
        item = await _evaluate_binding_item(
            session, node, binding, meta, quality_context, resolved_by_slot
        )
        if item.transformed_value is not None:
            resolved_by_slot[binding.field_key] = item.transformed_value
        items.append(item)
    if payload.should_include_unbound:
        for field_key, meta in meta_map.items():
            if field_key in bound_keys or not _matches_entity_filter(
                meta.entity_id, payload.entity_id
            ):
                continue
            items.append(
                DataQualityItemOut(
                    node_id=node.id,
                    module_type=node.module_type,
                    node_title=_node_title(node),
                    entity_id=meta.entity_id,
                    entity_label=meta.entity_label,
                    field_key=field_key,
                    slot_label=meta.slot_label,
                    source_kind="unbound",
                    sample_source="unbound",
                    is_realtime=False,
                    state="unbound",
                    unit=meta.unit,
                    precision=meta.precision,
                )
            )
    return items


async def inspect_data_quality(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: DataQualityIn,
    history_source: history_service.HistorySource | None,
    permissions: frozenset[str],
) -> DataQualityOut:
    """生成整屏或单节点数据质量与最终展示值对照报告，严守权限隔离。

    Args: session, dashboard_id, payload, history_source, permissions。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    state = await load_state(session, dashboard.id)
    can_view_collect = "collect:view" in permissions
    can_view_dataset = "dataset:view" in permissions
    now_ms = (
        int(datetime.now(UTC).timestamp() * 1000)
        if payload.now_ms is None
        else payload.now_ms
    )
    target_nodes = [
        node
        for node in state.nodes
        if payload.node_id is None or node.id == payload.node_id
    ]
    point_keys = [
        binding.node_key
        for node in target_nodes
        for binding in state.bindings_of(node.id)
        if binding.source_kind == "opcua" and binding.node_key
    ]
    try:
        point_specs = (
            await read_point_specs(session, point_keys)
            if can_view_collect and point_keys
            else {}
        )
    except SQLAlchemyError:
        point_specs = {}
    quality_context = _QualityContext(
        sample_values=payload.sample_values,
        point_specs=point_specs,
        history_source=history_source,
        dataset_cache={},
        can_view_collect=can_view_collect,
        can_view_dataset=can_view_dataset,
        now_ms=now_ms,
    )
    items: list[DataQualityItemOut] = []
    for node in target_nodes:
        items.extend(
            await _inspect_node_items(
                session, node, state, payload, quality_context
            )
        )
    return DataQualityOut(
        dashboard_id=dashboard.id,
        row_version=dashboard.row_version,
        summary=_summarize_items(items),
        items=items,
    )
