"""对选定节点限定读取量，按调用者原权限核对绑定与样本状态。"""

import asyncio
from typing import Any

import httpx

from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.gateway import Execute, Outcome, request_operation


async def _read(
    catalog: Catalog, client: httpx.AsyncClient, args: Execute
) -> Outcome:
    return await request_operation(client, catalog.lookup(args.operation), args)


_LIMIT = 8
_KEY_PARTS = 3


def _data(out: Outcome) -> Any:
    return out.value.get("data") if isinstance(out.value, dict) else None


async def _sample(
    catalog: Catalog, client: httpx.AsyncClient, binding: dict[str, Any]
) -> dict[str, object]:
    kind = binding["source_kind"]
    col = None
    if kind in {"archive", "opcua"}:
        source: dict[str, Any] = (
            (binding.get("detail_json") or {}) if kind == "archive" else binding
        )
        key = source.get("node_key")
        if not isinstance(key, str) or not key.strip():
            return {"state": "invalid_node_key"}
        args = Execute(
            operation="collection.get_latest_history",
            query={"node_key": key},
        )
    elif kind == "dataset":
        lookup = await _dataset_target(catalog, client, binding)
        if isinstance(lookup, dict):
            return lookup
        args, col = lookup
    else:
        return {
            "state": (
                "static_value" if kind == "static" else "computed_not_probed"
            )
        }
    out = await _read(catalog, client, args)
    if out.has_failed:
        return _failed(out)
    data: dict[str, Any] = _data(out) or {}
    values: dict[str, Any] = data.get("values") or {}
    computed: dict[str, Any] = data.get("computed") or {}
    if not data or (
        col and values.get(col) is None and computed.get(col) is None
    ):
        return {"state": "no_sample"}
    return {
        "state": "sample_available",
        "source": "latest_archive" if kind == "opcua" else kind,
        "ts": data.get("ts"),
        "quality": data.get("quality"),
    }


def _failed(out: Outcome) -> dict[str, object]:
    return {
        "state": (
            "permission_denied"
            if out.status in (401, 403)
            else "source_unavailable"
        ),
        "http_status": out.status,
    }


async def probe_node(
    catalog: Catalog,
    client: httpx.AsyncClient,
    node: dict[str, Any],
    *,
    deadline_s: float | None = None,
) -> dict[str, object]:
    bindings = node["bindings"]
    result: list[dict[str, object]] = []
    try:
        async with asyncio.timeout_at(deadline_s):
            for binding in bindings[:_LIMIT]:
                sample = await _sample(catalog, client, binding)
                result.append({"slot": binding["field_key"], **sample})
    except (TimeoutError, httpx.TimeoutException):
        return {
            "binding_count": len(bindings),
            "state": "timeout",
            "slots": result,
            "truncated": True,
            "note": "绑定核对超时，仅展示已完成的槽位。",
        }
    return {
        "binding_count": len(bindings),
        "state": "unbound" if not bindings else "configured",
        "slots": result,
        "truncated": len(bindings) > _LIMIT,
        "note": "静态配置模块可在零绑定时正常显示；点位核对使用最近归档样本。",
    }


async def _dataset_target(
    catalog: Catalog, client: httpx.AsyncClient, binding: dict[str, Any]
) -> tuple[Execute, str] | dict[str, object]:
    detail: dict[str, Any] = binding.get("detail_json") or {}
    key = str(
        detail.get("datasetKey") or detail.get("dataset_key") or ""
    ).split(":")
    if len(key) != _KEY_PARTS or key[0] != "ds":
        return {"state": "invalid_dataset_key"}
    tables = await _read(
        catalog,
        client,
        Execute(
            operation="ledger.list_tables", query={"q": key[1], "size": 200}
        ),
    )
    if tables.has_failed:
        return _failed(tables)
    page: dict[str, Any] = _data(tables) or {}
    rows: list[dict[str, Any]] = page.get("items", [])
    row = next(
        (x for x in rows if x["code"] == key[1]),
        None,
    )
    if not row:
        return {"state": "table_not_resolved"}
    col = key[2]
    args = Execute(operation="ledger.read_latest", path={"table_id": row["id"]})
    return args, col
