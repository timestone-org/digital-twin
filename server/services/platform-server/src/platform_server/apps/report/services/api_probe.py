"""探测第三方 HTTP/HTTPS 接口并生成字段映射建议。"""

import json
import re
from collections.abc import Sequence
from decimal import Decimal, InvalidOperation
from typing import Literal

import httpx

from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.api_source import (
    MAX_COLUMNS,
    ReportApiColumn,
    ReportApiConnection,
    ReportApiProbeColumnOut,
    ReportApiProbeIn,
    ReportApiProbeOut,
    ReportApiSource,
)
from platform_server.apps.report.services.api_request import (
    fetch_single_with_meta,
)
from platform_server.apps.report.services.api_source import (
    ApiJson,
    build_api_request,
    parse_api_json,
)

MAX_PREVIEW_CHARS = 4000  # 响应 JSON 预览最大字符数
MAX_SAMPLE_ROWS = 5  # 样例预览最大行数
MAX_SCAN_DEPTH = 4  # 结构探测最大深度
_ENVELOPE_KEYS = (  # 自动识别列表时的常见外层键名
    "items",
    "list",
    "rows",
    "records",
    "data",
    "result",
    "results",
)
# 自动识别时间列时的字段名关键词。
_TIME_HINTS = ("time", "ts", "timestamp", "date", "created_at", "updated_at")


def _escape_token(token: str) -> str:
    """转义路径令牌中的特殊字符。Args: token。"""
    return token.replace("~", "~0").replace("/", "~1")


def _locate(document: ApiJson, pointer: str) -> ApiJson:
    """按路径在响应文档中定位目标值。Args: document, pointer。"""
    value = document
    for raw in pointer.split("/")[1:] if pointer else ():
        key = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(value, dict) and key in value:
            value = value[key]
        elif isinstance(value, list) and re.fullmatch(r"0|[1-9]\d*", key):
            index = int(key)
            if index >= len(value):
                raise ReportInvalid("指定的数据位置超出响应数组长度")
            value = value[index]
        else:
            raise ReportInvalid(
                "响应中不存在指定的数据位置，请检查路径或留空自动识别"
            )
    return value


def _auto_rows_pointer(
    document: ApiJson,
) -> tuple[str, Literal["auto", "single"], ApiJson]:
    """自动识别响应中的记录路径与结构形态。Args: document。"""
    if isinstance(document, list):
        shape: Literal["auto", "single"] = (
            "single"
            if document and all(not isinstance(item, dict) for item in document)
            else "auto"
        )
        return "", shape, document
    if isinstance(document, dict):
        found = _find_list_or_object(document, "", 0)
        if found is not None:
            return found
        return "", "auto", document
    raise ReportInvalid("API 响应根节点既不是对象也不是数组，无法映射字段")


def _find_list_or_object(
    node: dict[str, ApiJson], prefix: str, depth: int
) -> tuple[str, Literal["auto", "single"], ApiJson] | None:
    """在对象内查找可映射的列表或子对象。Args: node, prefix, depth。"""
    if depth >= MAX_SCAN_DEPTH:
        return None
    for key in _ENVELOPE_KEYS:
        if key not in node:
            continue
        child = node[key]
        child_pointer = f"{prefix}/{_escape_token(key)}"
        if isinstance(child, list):
            shape: Literal["auto", "single"] = (
                "single"
                if child and all(not isinstance(item, dict) for item in child)
                else "auto"
            )
            return child_pointer, shape, child
        if isinstance(child, dict):
            nested = _find_list_or_object(child, child_pointer, depth + 1)
            if nested is not None:
                return nested
            if key in ("data", "result"):
                return child_pointer, "auto", child
    return None


def _infer_type(value: ApiJson) -> Literal["number", "text", "boolean"]:
    """推断单个样例值的字段类型。Args: value。"""
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, Decimal)):
        return "number"
    if isinstance(value, str):
        text = value.strip()
        if text:
            try:
                parsed = Decimal(text.replace(",", ""))
                if parsed.is_finite():
                    return "number"
            except InvalidOperation:
                pass
    return "text"


def _sample_text(value: ApiJson) -> str:
    """将样例值转为有界展示文本。Args: value。"""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, Decimal):
        return format(value, "f")
    return str(value)[:120]


def _safe_key(raw: str, used: set[str], fallback_index: int) -> str:
    """生成唯一且合法的列键名。Args: raw, used, fallback_index。"""
    cleaned = re.sub(r"[^A-Za-z0-9_]", "_", raw).strip("_")
    if not cleaned or cleaned[0].isdigit():
        cleaned = f"col_{cleaned}" if cleaned else f"col_{fallback_index}"
    cleaned = cleaned[:56]
    candidate = cleaned
    suffix = 2
    while candidate in used:
        candidate = f"{cleaned[:50]}_{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


def _collect_object_fields(
    row: dict[str, ApiJson],
    prefix: str,
    used: set[str],
    output: list[ReportApiProbeColumnOut],
    depth: int,
) -> None:
    """提取对象中的标量字段建议。Args: row, prefix, used, output, depth。"""
    if depth > MAX_SCAN_DEPTH or len(output) >= MAX_COLUMNS:
        return
    for key, value in row.items():
        if len(output) >= MAX_COLUMNS:
            return
        pointer = f"{prefix}/{_escape_token(key)}"
        if isinstance(value, dict):
            _collect_object_fields(value, pointer, used, output, depth + 1)
        elif isinstance(value, list):
            continue
        else:
            output.append(
                ReportApiProbeColumnOut(
                    key=_safe_key(key, used, len(output) + 1),
                    name=key[:128] or f"字段{len(output) + 1}",
                    pointer=pointer,
                    data_type=_infer_type(value),
                    sample=_sample_text(value),
                )
            )


def _suggest_columns(
    selected: ApiJson, row_shape: Literal["auto", "single"]
) -> tuple[
    list[ReportApiProbeColumnOut], str | None, list[dict[str, str]], int
]:
    """生成建议列、时间字段、样例行与记录数。Args: selected, row_shape。"""
    if row_shape == "single" and isinstance(selected, list):
        used: set[str] = set()
        cols = [
            ReportApiProbeColumnOut(
                key=_safe_key(f"item_{index + 1}", used, index + 1),
                name=f"第 {index + 1} 项",
                pointer=f"/{index}",
                data_type=_infer_type(item),
                sample=_sample_text(item),
            )
            for index, item in enumerate(selected[:MAX_COLUMNS])
        ]
        sample = {col.key: col.sample for col in cols}
        return cols, None, [sample] if cols else [], 1
    rows = (
        [item for item in selected if isinstance(item, dict)]
        if isinstance(selected, list)
        else [selected] if isinstance(selected, dict) else []
    )
    if not rows:
        return [], None, [], 0
    used_keys: set[str] = set()
    cols: list[ReportApiProbeColumnOut] = []
    _collect_object_fields(rows[0], "", used_keys, cols, 0)
    time_pointer = _guess_time_pointer(cols)
    sample_rows = [
        {
            col.key: _sample_text(_safe_lookup(row, col.pointer))
            for col in cols[:20]
        }
        for row in rows[:MAX_SAMPLE_ROWS]
    ]
    return cols, time_pointer, sample_rows, len(rows)


def _safe_lookup(row: ApiJson, pointer: str) -> ApiJson:
    """安全读取指定路径的值，缺失时返回空。Args: row, pointer。"""
    try:
        return _locate(row, pointer)
    except ReportInvalid:
        return None


def _guess_time_pointer(
    columns: Sequence[ReportApiProbeColumnOut],
) -> str | None:
    """推测列集合中的时间字段路径。Args: columns。"""
    for col in columns:
        lowered = col.name.casefold()
        if any(
            hint == lowered or lowered.endswith(f"_{hint}")
            for hint in _TIME_HINTS
        ):
            return col.pointer
    return None


def _json_preview(document: ApiJson) -> str:
    """生成有长度上限的 JSON 预览文本。Args: document。"""

    def _default(value: object) -> object:
        """将无法直接序列化的值转为文本。Args: value。"""
        return format(value, "f") if isinstance(value, Decimal) else str(value)

    text = json.dumps(document, ensure_ascii=False, indent=2, default=_default)
    if len(text) > MAX_PREVIEW_CHARS:
        return text[:MAX_PREVIEW_CHARS] + "\n... (已截断)"
    return text


async def probe_api_source(
    payload: ReportApiProbeIn,
    connections: Sequence[ReportApiConnection],
    timezone: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ReportApiProbeOut:
    """探测目标接口并生成字段映射建议。

    Args: payload, connections, timezone, transport。
    """
    connection = next(
        (item for item in connections if item.code == payload.connection), None
    )
    if connection is None:
        raise ReportInvalid(f"API 连接「{payload.connection}」未配置或已停用")
    dummy_source = ReportApiSource(
        code="probe",
        name="接口测试",
        connection=payload.connection,
        path=payload.path,
        method=payload.method,
        query=payload.query,
        body=payload.body,
        rows_pointer=payload.rows_pointer,
        row_shape=payload.row_shape,
        offset=payload.offset,
        columns=[ReportApiColumn(key="probe", name="测试", pointer="")],
    )
    request, _, _ = build_api_request(
        dummy_source, connection, payload.period, payload.granularity, timezone
    )
    meta = await fetch_single_with_meta(request, transport=transport)
    document = parse_api_json(meta.payload)
    if payload.rows_pointer:
        detected_pointer = payload.rows_pointer
        detected_shape = payload.row_shape
        selected = _locate(document, payload.rows_pointer)
    else:
        detected_pointer, detected_shape, selected = _auto_rows_pointer(
            document
        )
        if payload.row_shape == "single":
            detected_shape = "single"
    columns, time_pointer, sample_rows, row_count = _suggest_columns(
        selected, detected_shape
    )
    return ReportApiProbeOut(
        http_status=meta.status_code,
        duration_ms=meta.duration_ms,
        detected_rows_pointer=detected_pointer,
        detected_row_shape=detected_shape,
        row_count=row_count,
        suggested_time_pointer=time_pointer,
        suggested_columns=columns,
        sample_rows=sample_rows,
        sample_json_preview=_json_preview(document),
    )
