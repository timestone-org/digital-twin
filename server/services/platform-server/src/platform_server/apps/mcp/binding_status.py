"""对选定节点按分页与过滤条件核对绑定样本状态，复用调用者原权限。"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, cast

import httpx
from pydantic import JsonValue

from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.gateway import Execute, Outcome, request_operation
from platform_server.apps.mcp.module_guide import resolve_binding_rows

_DEFAULT_LIMIT = 8  # 单次核对默认绑定条数上限
_MAX_LIMIT = 50  # 单次核对允许的最大条数
_KEY_PARTS = 3  # 台账列键分段数量
_GOOD_QUALITIES = frozenset({"good", "ok"})  # 正常采集质量字面量集合
_DATASET_STALE_TOLERANCE_MS = 60_000  # 聚合台账过期容差毫秒数
_BATCH_CODE_CHUNK = 100  # 单次批量台账最新值查询编码上限


@dataclass(frozen=True)
class ProbeOptions:
    """定义节点绑定探测的分页、实体/槽位过滤、模块规格与时钟参数。"""

    authoring: Mapping[str, Any] | None = None
    offset: int = 0
    limit: int = _DEFAULT_LIMIT
    entity_id: str | None = None
    field_key: str | None = None
    now_ms: int | None = None


@dataclass(frozen=True)
class _SlotMeta:
    """记录单个绑定槽解析出的实体标识与可读标题。"""

    entity_id: str
    entity: str


@dataclass(frozen=True)
class _ProbeContext:
    """封装单轮绑定探测所需的目录、客户端、鉴权头、预读台账与时钟。"""

    catalog: Catalog
    client: httpx.AsyncClient
    dataset_batch: Mapping[str, dict[str, Any]]
    dataset_error: dict[str, object] | None
    now_ms: int
    authorization: str | None = None


async def _read(
    catalog: Catalog,
    client: httpx.AsyncClient,
    args: Execute,
    *,
    authorization: str | None = None,
) -> Outcome:
    """通过目录与网关执行单次只读操作。

    Args: catalog, client, args, authorization。
    """
    return await request_operation(
        client,
        catalog.lookup(args.operation),
        args,
        authorization=authorization,
    )


def _data(out: Outcome) -> Any:
    """提取网关响应中的业务数据载荷。Args: out。"""
    return out.value.get("data") if isinstance(out.value, dict) else None


def _failed(out: Outcome) -> dict[str, object]:
    """将失败的下游响应转换为绑定核对状态且不泄露业务值。Args: out。"""
    return {
        "state": (
            "permission_denied"
            if out.status in (401, 403)
            else "source_unavailable"
        ),
        "http_status": out.status,
    }


def _parse_dataset_key(binding: Mapping[str, Any]) -> tuple[str, str] | None:
    """解析台账绑定中的表编码与列名。Args: binding。"""
    detail = cast(dict[str, Any], binding.get("detail_json") or {})
    raw = str(detail.get("dataset_key") or detail.get("datasetKey") or "")
    parts = raw.split(":")
    if len(parts) != _KEY_PARTS or parts[0] != "ds":
        return None
    if not parts[1].strip() or not parts[2].strip():
        return None
    return parts[1].strip(), parts[2].strip()


def _parse_iso_ms(ts: object) -> int | None:
    """将 RFC3339 时刻字符串解析为 UTC 毫秒时间戳。Args: ts。"""
    if not isinstance(ts, str) or not ts.strip():
        return None
    try:
        parsed = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return int(parsed.timestamp() * 1000)


def _is_dataset_stale(item: Mapping[str, Any], ts_ms: int, now_ms: int) -> bool:
    """按前端同口径判断聚合台账最新样本是否已陈旧。

    Args: item, ts_ms, now_ms。
    """
    if item.get("collect_mode") != "aggregate":
        return False
    interval_ms = item.get("collect_interval_ms")
    if not isinstance(interval_ms, int) or isinstance(interval_ms, bool):
        return False
    if item.get("is_enabled") is False:
        return True
    stale_at_ms = ts_ms + interval_ms * 2 + _DATASET_STALE_TOLERANCE_MS
    return now_ms > stale_at_ms


def _eval_dataset_binding(
    binding: Mapping[str, Any], context: _ProbeContext
) -> dict[str, object]:
    """依据批量最新值结果评估单条台账绑定的样本状态。Args: binding, context。"""
    parsed = _parse_dataset_key(binding)
    if parsed is None:
        return {"state": "invalid_dataset_key", "source": "dataset"}
    if context.dataset_error is not None:
        return dict(context.dataset_error)
    code, col = parsed
    item = context.dataset_batch.get(code)
    if item is None or item.get("is_missing"):
        return {"state": "table_not_resolved", "source": "dataset"}
    declared = item.get("column_keys")
    if isinstance(declared, list) and declared and col not in declared:
        return {"state": "column_not_found", "source": "dataset"}
    ts = item.get("ts")
    values = cast(dict[str, Any], item.get("values") or {})
    computed = cast(dict[str, Any], item.get("computed") or {})
    value = (
        values.get(col) if values.get(col) is not None else computed.get(col)
    )
    if ts is None or value is None:
        return {"state": "no_sample", "source": "dataset", "ts": ts}
    ts_ms = _parse_iso_ms(ts)
    is_stale = (
        _is_dataset_stale(item, ts_ms, context.now_ms)
        if ts_ms is not None
        else False
    )
    return {
        "state": "stale" if is_stale else "sample_available",
        "source": "dataset",
        "ts": ts,
        "value": value,
        "is_stale": is_stale,
    }


async def _sample_point(
    binding: Mapping[str, Any], context: _ProbeContext
) -> dict[str, object]:
    """探测实时点位或历史归档绑定的最近归档样本状态。

    Args: binding, context。
    """
    kind = str(binding["source_kind"])
    source = (
        cast(dict[str, Any], binding.get("detail_json") or {})
        if kind == "archive"
        else binding
    )
    key = source.get("node_key")
    if not isinstance(key, str) or not key.strip():
        return {"state": "invalid_node_key"}
    args = Execute(
        operation="collection.get_latest_history",
        query={"node_key": key},
    )
    out = await _read(
        context.catalog,
        context.client,
        args,
        authorization=context.authorization,
    )
    if out.has_failed:
        return _failed(out)
    data = cast(dict[str, Any], _data(out) or {})
    if not data:
        return {
            "state": "no_sample",
            "source": "latest_archive" if kind == "opcua" else "archive",
            "is_realtime": False,
        }
    quality = data.get("quality")
    is_bad_quality = (
        isinstance(quality, str)
        and quality.strip() != ""
        and quality.strip().lower() not in _GOOD_QUALITIES
    )
    sample: dict[str, object] = {
        "state": "bad_quality" if is_bad_quality else "sample_available",
        "source": "latest_archive" if kind == "opcua" else "archive",
        "is_realtime": False,
        "ts": data.get("ts"),
        "quality": quality,
    }
    if "value" in data:
        sample["value"] = data["value"]
    return sample


async def _sample(
    binding: Mapping[str, Any], context: _ProbeContext
) -> dict[str, object]:
    """按绑定来源种类分派单条样本探测。Args: binding, context。"""
    kind = str(binding["source_kind"])
    if kind in {"archive", "opcua"}:
        return await _sample_point(binding, context)
    if kind == "dataset":
        return _eval_dataset_binding(binding, context)
    if kind == "static":
        if "static_value_json" in binding:
            return {
                "state": "static_value",
                "source": "static",
                "value": binding["static_value_json"],
            }
        return {"state": "static_value"}
    return {"state": "computed_not_probed"}


async def _prefetch_datasets(
    catalog: Catalog,
    client: httpx.AsyncClient,
    bindings: Sequence[Mapping[str, Any]],
    *,
    authorization: str | None = None,
) -> tuple[dict[str, dict[str, Any]], dict[str, object] | None]:
    """按表编码去重并通过批量最新值接口一次性预取本页台账样本。

    Args: catalog, client, bindings, authorization。
    """
    codes: list[str] = []
    for binding in bindings:
        if binding.get("source_kind") != "dataset":
            continue
        parsed = _parse_dataset_key(binding)
        if parsed is not None and parsed[0] not in codes:
            codes.append(parsed[0])
    if not codes:
        return {}, None
    found: dict[str, dict[str, Any]] = {}
    for start in range(0, len(codes), _BATCH_CODE_CHUNK):
        chunk = codes[start : start + _BATCH_CODE_CHUNK]
        out = await _read(
            catalog,
            client,
            Execute(
                operation="ledger.read_batch_latest",
                body={"codes": cast(list[JsonValue], chunk)},
            ),
            authorization=authorization,
        )
        if out.has_failed:
            return {}, _failed(out)
        data = cast(dict[str, Any], _data(out) or {})
        for raw_item in cast(list[object], data.get("items") or []):
            if isinstance(raw_item, dict):
                typed_item = cast(dict[str, Any], raw_item)
                if isinstance(typed_item.get("code"), str):
                    found[str(typed_item["code"])] = typed_item
    return found, None


def _entity_index(
    node: Mapping[str, Any], authoring: Mapping[str, Any] | None
) -> dict[str, _SlotMeta]:
    """依据模块配置与槽位解析规则建立 field_key 到实体元信息的索引。

    Args: node, authoring。
    """
    module_type = node.get("module_type")
    config = node.get("config_json")
    if (
        authoring is None
        or not isinstance(module_type, str)
        or not isinstance(config, dict)
    ):
        return {}
    rows = resolve_binding_rows(
        module_type,
        cast(Mapping[str, Any], config),
        cast(Sequence[Mapping[str, Any]], node.get("bindings") or []),
        authoring,
    )
    index: dict[str, _SlotMeta] = {}
    for row in rows:
        entity_id = str(row.get("entityId") or "")
        entity = str(row.get("entity") or "")
        for key in cast(Sequence[object], row.get("fieldKeys") or ()):
            if isinstance(key, str):
                index[key] = _SlotMeta(entity_id=entity_id, entity=entity)
    return index


def _matches_entity(meta: _SlotMeta | None, target: str) -> bool:
    """判断槽位元信息是否命中实体或实体槽位过滤条件。Args: meta, target。"""
    if meta is None or not meta.entity_id:
        return False
    return meta.entity_id == target or meta.entity_id.startswith(f"{target}::")


def _matches_field(field_key: str, target: str) -> bool:
    """判断绑定槽键是否命中精确或前缀过滤条件。Args: field_key, target。"""
    return field_key.startswith(target)


def _select_bindings(
    bindings: Sequence[dict[str, Any]],
    meta_by_key: Mapping[str, _SlotMeta],
    entity_id: str | None,
    field_key: str | None,
) -> list[dict[str, Any]]:
    """按固定顺序排序并筛选满足实体与槽位条件的绑定列表。

    Args: bindings, meta_by_key, entity_id, field_key。
    """
    ordered = sorted(
        bindings,
        key=lambda item: (
            str(item.get("field_key") or ""),
            str(item.get("id") or ""),
        ),
    )
    return [
        binding
        for binding in ordered
        if (
            entity_id is None
            or _matches_entity(
                meta_by_key.get(str(binding.get("field_key") or "")), entity_id
            )
        )
        and (
            field_key is None
            or _matches_field(str(binding.get("field_key") or ""), field_key)
        )
    ]


async def _probe_page_slots(
    page: Sequence[Mapping[str, Any]],
    context: _ProbeContext,
    meta_by_key: Mapping[str, _SlotMeta],
    result: list[dict[str, object]],
) -> None:
    """逐条探测当前分页槽位并把附带实体标识的条目追加到结果列表。

    Args: page, context, meta_by_key, result。
    """
    for binding in page:
        sample = await _sample(binding, context)
        slot_key = str(binding["field_key"])
        entry: dict[str, object] = {"slot": slot_key, **sample}
        meta = meta_by_key.get(slot_key)
        if meta is not None and meta.entity_id:
            entry["entity_id"] = meta.entity_id
            entry["entity"] = meta.entity
        result.append(entry)


async def probe_node(
    catalog: Catalog,
    client: httpx.AsyncClient,
    node: dict[str, Any],
    *,
    deadline_s: float | None = None,
    options: ProbeOptions | None = None,
    authorization: str | None = None,
) -> dict[str, object]:
    """按分页与过滤条件核对节点绑定并汇总槽位状态。

    Args: catalog, client, node, deadline_s, options, authorization。
    """
    probe_options = options or ProbeOptions()
    bindings = cast(list[dict[str, Any]], node.get("bindings") or [])
    page_limit = max(1, min(probe_options.limit, _MAX_LIMIT))
    page_offset = max(0, probe_options.offset)
    meta_by_key = _entity_index(node, probe_options.authoring)
    matched = _select_bindings(
        bindings,
        meta_by_key,
        probe_options.entity_id,
        probe_options.field_key,
    )
    page = matched[page_offset : page_offset + page_limit]
    current_ms = (
        int(datetime.now(UTC).timestamp() * 1000)
        if probe_options.now_ms is None
        else probe_options.now_ms
    )
    result: list[dict[str, object]] = []
    try:
        async with asyncio.timeout_at(deadline_s):
            dataset_batch, dataset_error = await _prefetch_datasets(
                catalog, client, page, authorization=authorization
            )
            context = _ProbeContext(
                catalog=catalog,
                client=client,
                dataset_batch=dataset_batch,
                dataset_error=dataset_error,
                now_ms=current_ms,
                authorization=authorization,
            )
            await _probe_page_slots(page, context, meta_by_key, result)
    except (TimeoutError, httpx.TimeoutException):
        return {
            "binding_count": len(bindings),
            "matched_count": len(matched),
            "offset": page_offset,
            "limit": page_limit,
            "has_more": True,
            "next_offset": page_offset + len(result),
            "state": "timeout",
            "slots": result,
            "truncated": True,
            "note": "绑定核对超时，仅展示已完成的槽位。",
        }
    has_more = page_offset + len(page) < len(matched)
    state = (
        "unbound"
        if not bindings
        else "no_match" if not matched else "configured"
    )
    return {
        "binding_count": len(bindings),
        "matched_count": len(matched),
        "offset": page_offset,
        "limit": page_limit,
        "has_more": has_more,
        "next_offset": page_offset + len(page) if has_more else None,
        "state": state,
        "slots": result,
        "truncated": has_more,
        "note": (
            "静态配置模块可在零绑定时正常显示；"
            "点位核对取最近归档样本（非实时流），台账核对走批量最新值。"
        ),
    }
