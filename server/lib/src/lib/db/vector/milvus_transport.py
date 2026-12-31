"""提供 Milvus REST v2 惰性 HTTP 传输层与请求响应编解码内部辅助函数。"""

from __future__ import annotations

import importlib
import json
import math
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Any, Protocol, cast

from lib.db.dialects.protocol import PoolProfile
from lib.db.vector.milvus_protocol import (
    MilvusCollectionSpec,
    MilvusConsistencyLevel,
    MilvusError,
    MilvusErrorKind,
    MilvusFieldSpec,
    MilvusIndexSpec,
    MilvusSearchHit,
    MilvusSearchOptions,
    classify_milvus_error,
)

HTTP_ERROR_STATUS = 400  # 判定 HTTP 失败状态码的起始阈值
DEFAULT_QUERY_LIMIT = 16384  # 空过滤查询未显式传上限时的默认返回上限
COUNT_OUTPUT_FIELDS = ("count(*)",)  # 聚合计数查询的固定输出字段元组


class _HttpxResponseProtocol(Protocol):
    """定义动态加载 HTTP 响应对象的最小读取接口。"""

    status_code: int
    content: bytes


class _HttpxAsyncClientProtocol(Protocol):
    """定义动态加载异步 HTTP 客户端的最小调用接口。"""

    def post(
        self,
        url: str,
        **kwargs: object,
    ) -> Awaitable[_HttpxResponseProtocol]:
        """发送 JSON POST 请求并返回可等待的响应对象。Args: url, kwargs。"""
        ...

    async def aclose(self) -> None:
        """异步关闭底层连接池。"""
        ...


def _resolve_callable(target: object, member_name: str) -> Callable[..., Any]:
    """按名称提取动态模块中的可调用成员并校验其可调用性。

    Args: target, member_name。
    """
    member = getattr(target, member_name)
    if not callable(member):
        raise TypeError(f"HTTP 客户端模块成员 {member_name} 不可调用")
    return cast("Callable[..., Any]", member)


def load_httpx_module() -> object:
    """按需惰性加载 httpx 模块，缺失时抛出不可重试连接异常。"""
    try:
        return importlib.import_module("httpx")
    except ModuleNotFoundError as error:
        raise MilvusError(
            "未安装 httpx 异步 HTTP 客户端",
            kind=MilvusErrorKind.CONNECTION,
            is_retryable=False,
        ) from error


class HttpxMilvusTransport:
    """基于惰性加载 httpx.AsyncClient 的 Milvus REST 异步传输层实现。"""

    def __init__(self, *, profile: PoolProfile) -> None:
        """初始化延迟创建的传输层实例。Args: profile。"""
        self._profile = profile
        self._client: _HttpxAsyncClientProtocol | None = None

    def _ensure_client(self) -> _HttpxAsyncClientProtocol:
        """按需构造并复用配置了超时与连接池上限的异步 HTTP 客户端。"""
        if self._client is not None:
            return self._client
        module = load_httpx_module()
        timeout_factory = _resolve_callable(module, "Timeout")
        limits_factory = _resolve_callable(module, "Limits")
        client_factory = _resolve_callable(module, "AsyncClient")
        request_timeout_s = max(
            1.0, self._profile.statement_timeout_ms / 1000.0
        )
        max_connections = max(
            1, self._profile.pool_size + self._profile.max_overflow
        )
        timeout_config = timeout_factory(
            connect=self._profile.connect_timeout_s,
            read=request_timeout_s,
            write=request_timeout_s,
            pool=self._profile.connect_timeout_s,
        )
        limits_config = limits_factory(
            max_connections=max_connections,
            max_keepalive_connections=max(1, self._profile.pool_size),
        )
        client = cast(
            "_HttpxAsyncClientProtocol",
            client_factory(timeout=timeout_config, limits=limits_config),
        )
        self._client = client
        return client

    async def post(
        self,
        url: str,
        *,
        payload: Mapping[str, object],
        headers: Mapping[str, str],
        timeout_s: float,
    ) -> tuple[int, bytes]:
        """发送 REST v2 JSON POST 请求并返回 HTTP 状态码与原始响应字节。

        Args: url, payload, headers, timeout_s。
        """
        client = self._ensure_client()
        response = await client.post(
            url,
            json=payload,
            headers=headers,
            timeout=timeout_s,
        )
        return int(response.status_code), bytes(response.content)

    async def aclose(self) -> None:
        """关闭已创建的底层异步 HTTP 客户端连接池。"""
        client = self._client
        self._client = None
        if client is not None:
            await client.aclose()


def build_field_schema(spec: MilvusFieldSpec) -> dict[str, object]:
    """将字段规格序列化为 Milvus REST v2 建表字段字典。Args: spec。"""
    entry: dict[str, object] = {
        "fieldName": spec.name,
        "dataType": spec.data_type,
        "isPrimary": spec.is_primary,
    }
    if spec.is_nullable:
        entry["isNullable"] = True
    if spec.data_type == "VarChar" and spec.max_length is not None:
        entry["elementTypeParams"] = {"max_length": spec.max_length}
    elif spec.data_type == "FloatVector" and spec.dim is not None:
        entry["elementTypeParams"] = {"dim": spec.dim}
    return entry


def build_index_param(spec: MilvusIndexSpec) -> dict[str, object]:
    """将索引规格序列化为 Milvus REST v2 建索引载荷项。Args: spec。"""
    entry: dict[str, object] = {
        "fieldName": spec.field_name,
        "indexName": spec.index_name,
        "indexType": spec.index_type,
    }
    if spec.metric_type is not None:
        entry["metricType"] = spec.metric_type
    if spec.params:
        entry["params"] = dict(spec.params)
    return entry


def build_create_collection_payload(
    spec: MilvusCollectionSpec,
) -> dict[str, object]:
    """根据集合规格构造 REST v2 建集合请求载荷。Args: spec。"""
    return {
        "collectionName": spec.name,
        "schema": {
            "autoId": any(field.is_auto_id for field in spec.fields),
            "enableDynamicField": spec.is_dynamic_field_enabled,
            "fields": [build_field_schema(field) for field in spec.fields],
        },
        "params": {
            "consistencyLevel": spec.consistency_level,
        },
    }


def build_search_payload(
    collection_name: str,
    *,
    vector: Sequence[float],
    anns_field: str,
    limit: int,
    options: MilvusSearchOptions,
    default_consistency: MilvusConsistencyLevel,
) -> dict[str, object]:
    """构造 REST v2 近似近邻检索请求体。

    Args: collection_name, vector, anns_field, limit, options,
        default_consistency。
    """
    consistency = options.consistency_level or default_consistency
    search_params: dict[str, object] = {"metricType": options.metric_type}
    if options.search_params:
        search_params["params"] = dict(options.search_params)
    payload: dict[str, object] = {
        "collectionName": collection_name,
        "data": [[float(component) for component in vector]],
        "annsField": anns_field,
        "limit": limit,
        "consistencyLevel": consistency,
        "searchParams": search_params,
    }
    if options.filter_expr:
        payload["filter"] = options.filter_expr
    if options.output_fields:
        payload["outputFields"] = list(options.output_fields)
    return payload


def build_query_payload(
    collection_name: str,
    *,
    filter_expr: str,
    output_fields: tuple[str, ...],
    limit: int | None,
    offset: int | None,
    consistency_level: MilvusConsistencyLevel | None,
) -> dict[str, object]:
    """构造 REST v2 标量查询请求体并补全空过滤默认上限。

    Args: collection_name, filter_expr, output_fields, limit, offset,
        consistency_level。
    """
    effective_limit = limit
    if (
        not filter_expr
        and effective_limit is None
        and output_fields != COUNT_OUTPUT_FIELDS
    ):
        effective_limit = DEFAULT_QUERY_LIMIT
    payload: dict[str, object] = {
        "collectionName": collection_name,
        "filter": filter_expr,
        "consistencyLevel": consistency_level or "Strong",
    }
    if output_fields:
        payload["outputFields"] = list(output_fields)
    if effective_limit is not None:
        payload["limit"] = effective_limit
    if offset is not None:
        payload["offset"] = offset
    return payload


def decode_json_object(raw_bytes: bytes) -> dict[str, object] | None:
    """将响应字节解析为 JSON 对象字典，格式不符时返回 None。Args: raw_bytes。"""
    if not raw_bytes:
        return None
    try:
        decoded: object = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(decoded, dict):
        return None
    return cast("dict[str, object]", decoded)


def format_error_message(
    *,
    kind: MilvusErrorKind,
    vendor_code: int | None,
    http_status: int | None,
) -> str:
    """构造不含凭据与敏感正文的结构化 Milvus 异常摘要消息。

    Args: kind, vendor_code, http_status。
    """
    parts = [f"Milvus 操作失败（{kind.value}）"]
    if vendor_code is not None:
        parts.append(f"code={vendor_code}")
    if http_status is not None and http_status >= HTTP_ERROR_STATUS:
        parts.append(f"http={http_status}")
    return " ".join(parts)


def coerce_int(raw: object, *, default: int) -> int:
    """将响应中的计数字段安全转换为整数，缺失或类型不符时返回默认值。

    Args: raw, default。
    """
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw
    if isinstance(raw, str) and raw.strip().lstrip("-").isdigit():
        return int(raw.strip())
    return default


def build_request_headers(token: str, timeout_s: float) -> dict[str, str]:
    """构造包含超时预算与可选 Bearer 鉴权令牌的 REST 请求头。

    Args: token, timeout_s。
    """
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Request-Timeout": str(max(1, math.ceil(timeout_s))),
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def extract_string_list(data: object) -> list[str]:
    """从响应数据中提取字符串列表，非列表时返回空列表。Args: data。"""
    if not isinstance(data, list):
        return []
    return [str(item) for item in cast("list[object]", data)]


def extract_row_dicts(data: object) -> list[dict[str, object]]:
    """从响应数据中提取字典行列表，忽略非映射元素。Args: data。"""
    if not isinstance(data, list):
        return []
    return [
        dict(cast("Mapping[str, object]", item))
        for item in cast("list[object]", data)
        if isinstance(item, Mapping)
    ]


def extract_upsert_count(data: object, *, default: int) -> int:
    """从写入接口返回数据体提取写入条数。Args: data, default。"""
    if not isinstance(data, Mapping):
        return default
    raw_count = cast("Mapping[str, object]", data).get("upsertCount")
    return coerce_int(raw_count, default=default)


def extract_delete_count(data: object, *, default: int) -> int:
    """从删除接口返回数据体提取删除条数。Args: data, default。"""
    if not isinstance(data, Mapping):
        return default
    mapping = cast("Mapping[str, object]", data)
    raw = mapping.get("deleteCount", mapping.get("delete_count"))
    return coerce_int(raw, default=default)


def extract_primary_key_from_describe(
    description: Mapping[str, object],
) -> str | None:
    """从集合描述响应中提取主键字段名称。Args: description。"""
    fields_raw = description.get("fields")
    if not isinstance(fields_raw, list):
        return None
    for entry in cast("list[object]", fields_raw):
        if not isinstance(entry, Mapping):
            continue
        field_map = cast("Mapping[str, object]", entry)
        if field_map.get("primaryKey") or field_map.get("isPrimary"):
            raw_name = field_map.get("name") or field_map.get("fieldName")
            if isinstance(raw_name, str) and raw_name:
                return raw_name
    return None


def needs_primary_key_resolution(data: object) -> bool:
    """判断检索结果首条有效命中是否缺少通用 id 键而需解析主键名。Args: data。"""
    if not isinstance(data, list):
        return False
    for entry in cast("list[object]", data):
        if isinstance(entry, Mapping):
            return cast("Mapping[str, object]", entry).get("id") is None
    return False


def parse_search_hits(
    data: object, *, primary_key_field: str | None
) -> list[MilvusSearchHit]:
    """将 REST v2 检索响应数组解析为强类型命中列表。

    Args: data, primary_key_field。
    """
    if not isinstance(data, list):
        return []
    hits: list[MilvusSearchHit] = []
    for entry in cast("list[object]", data):
        if not isinstance(entry, Mapping):
            continue
        item = cast("Mapping[str, object]", entry)
        raw_id = item.get("id")
        if raw_id is None and primary_key_field is not None:
            raw_id = item.get(primary_key_field)
        raw_distance = item.get("distance")
        if (
            raw_id is None
            or not isinstance(raw_distance, int | float)
            or isinstance(raw_distance, bool)
        ):
            raise MilvusError(
                "Milvus 检索响应条目缺少有效主键或距离分数",
                kind=MilvusErrorKind.UNKNOWN,
                is_retryable=False,
            )
        fields = {
            key: value
            for key, value in item.items()
            if key not in ("id", "distance")
        }
        hits.append(
            MilvusSearchHit(
                id=str(raw_id),
                score=float(raw_distance),
                fields=fields,
            )
        )
    return hits


def chunk_sequence[ItemT](
    items: Sequence[ItemT], size: int
) -> list[Sequence[ItemT]]:
    """按固定批次上限切分输入序列。Args: items, size。"""
    return [
        items[offset : offset + size] for offset in range(0, len(items), size)
    ]


def unwrap_envelope(
    *,
    envelope: Mapping[str, object] | None,
    status_code: int,
    is_write: bool,
    allow_already_exists: bool,
) -> object:
    """解包 Milvus REST v2 响应信封并将异常状态映射为 MilvusError。

    Args: envelope, status_code, is_write, allow_already_exists。
    """
    vendor_code: int | None = None
    vendor_message = ""
    if envelope is not None:
        raw_code = envelope.get("code")
        if isinstance(raw_code, int) and not isinstance(raw_code, bool):
            vendor_code = raw_code
        raw_message = envelope.get("message")
        if isinstance(raw_message, str):
            vendor_message = raw_message
    if status_code >= HTTP_ERROR_STATUS:
        kind, is_retryable = classify_milvus_error(
            http_status=status_code,
            vendor_code=vendor_code,
            message=vendor_message,
            is_write=is_write,
        )
        raise MilvusError(
            format_error_message(
                kind=kind, vendor_code=vendor_code, http_status=status_code
            ),
            kind=kind,
            vendor_code=vendor_code,
            http_status=status_code,
            is_retryable=is_retryable,
        )
    if envelope is None or vendor_code is None:
        raise MilvusError(
            f"Milvus 响应格式无效（http={status_code}）",
            kind=MilvusErrorKind.UNKNOWN,
            http_status=status_code,
            is_retryable=False,
        )
    if vendor_code == 0:
        return envelope.get("data")
    if allow_already_exists and "already exist" in vendor_message.lower():
        return {}
    kind, is_retryable = classify_milvus_error(
        http_status=status_code,
        vendor_code=vendor_code,
        message=vendor_message,
        is_write=is_write,
    )
    raise MilvusError(
        format_error_message(
            kind=kind, vendor_code=vendor_code, http_status=status_code
        ),
        kind=kind,
        vendor_code=vendor_code,
        http_status=status_code,
        is_retryable=is_retryable,
    )
