"""提供知识库 Milvus 单元与离线回退集成测试使用的内存 REST v2 传输层假件。"""

from __future__ import annotations

import json
import math
import os
import re
import socket
import uuid
from collections.abc import AsyncGenerator, Callable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import cast

from lib.db import AsyncMilvusClient

_DEFAULT_HOST = "127.0.0.1"  # 默认测试 Milvus 主机地址
_DEFAULT_PORT = 19530  # 默认测试 Milvus REST 端口
_PROBE_TIMEOUT_S = 1.0  # 端口可达性探测超时秒数

_EQ_CLAUSE = re.compile(  # 标量等值过滤子句模式
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*==\s*(.+?)\s*$"
)
_NE_CLAUSE = re.compile(  # 标量不等过滤子句模式
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*!=\s*(.+?)\s*$"
)
_CMP_CLAUSE = re.compile(  # 数值范围比较过滤子句模式
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(<=|>=|<|>)\s*(-?\d+(?:\.\d+)?)\s*$"
)
_IN_CLAUSE = re.compile(  # 集合包含过滤子句模式
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s+in\s+\[(.*)\]\s*$"
)


def json_response(
    *,
    code: int = 0,
    data: object = None,
    message: str = "",
    status_code: int = 200,
) -> tuple[int, bytes]:
    """构造标准 Milvus REST v2 JSON 响应状态码与字节载荷。

    Args: code, data, message, status_code。
    """
    envelope: dict[str, object] = {"code": code}
    if data is not None:
        envelope["data"] = data
    if message:
        envelope["message"] = message
    return status_code, json.dumps(envelope).encode("utf-8")


@dataclass(frozen=True)
class RecordedMilvusRequest:
    """记录发往内存 Milvus 传输层的单次请求详情。"""

    url: str
    endpoint: str
    payload: dict[str, object]
    headers: dict[str, str]
    timeout_s: float


def _empty_index_records() -> list[dict[str, object]]:
    """返回空的索引定义列表。"""
    return []


def _empty_row_map() -> dict[str, dict[str, object]]:
    """返回空的主键到实体行映射。"""
    return {}


@dataclass
class _StoredCollection:
    """保存内存集合的模式、索引、加载态及全部实体记录。"""

    name: str
    primary_key: str
    schema: dict[str, object]
    indexes: list[dict[str, object]] = field(
        default_factory=_empty_index_records
    )
    rows: dict[str, dict[str, object]] = field(default_factory=_empty_row_map)
    is_loaded: bool = False


def _parse_literal(raw: str) -> object:
    """解析过滤表达式中的布尔、字符串或整数字面量。Args: raw。"""
    stripped = raw.strip()
    if stripped == "true":
        return True
    if stripped == "false":
        return False
    if stripped.startswith('"') and stripped.endswith('"'):
        return json.loads(stripped)
    return int(stripped)


def _compare_numeric(actual: object, operator: str, threshold: float) -> bool:
    """比较数值字段与阈值是否满足指定关系运算。

    Args: actual, operator, threshold。
    """
    if isinstance(actual, bool) or not isinstance(actual, int | float):
        return False
    numeric = float(actual)
    if operator == "<":
        return numeric < threshold
    if operator == "<=":
        return numeric <= threshold
    if operator == ">":
        return numeric > threshold
    return numeric >= threshold


def _matches_clause(row: Mapping[str, object], clause: str) -> bool:
    """判断单条实体是否满足单个标量过滤子句。Args: row, clause。"""
    in_match = _IN_CLAUSE.match(clause)
    if in_match is not None:
        field_name = in_match.group(1)
        items_text = in_match.group(2).strip()
        if not items_text:
            return False
        parsed = json.loads(f"[{items_text}]")
        return row.get(field_name) in parsed
    eq_match = _EQ_CLAUSE.match(clause)
    if eq_match is not None:
        return row.get(eq_match.group(1)) == _parse_literal(eq_match.group(2))
    ne_match = _NE_CLAUSE.match(clause)
    if ne_match is not None:
        return row.get(ne_match.group(1)) != _parse_literal(ne_match.group(2))
    cmp_match = _CMP_CLAUSE.match(clause)
    if cmp_match is not None:
        return _compare_numeric(
            row.get(cmp_match.group(1)),
            cmp_match.group(2),
            float(cmp_match.group(3)),
        )
    return True


def _matches_filter(row: Mapping[str, object], filter_expr: str) -> bool:
    """判断单条实体是否满足由 and 连接的标量过滤表达式。

    Args: row, filter_expr。
    """
    if not filter_expr.strip():
        return True
    return all(
        _matches_clause(row, clause) for clause in filter_expr.split(" and ")
    )


def _vector_score(
    left: Sequence[float], right: Sequence[float], metric_type: str
) -> float:
    """按指定向量度量计算两条向量的相似度或距离分数。

    Args: left, right, metric_type。
    """
    dot = sum(a * b for a, b in zip(left, right, strict=True))
    if metric_type == "IP":
        return dot
    if metric_type == "L2":
        return sum((a - b) ** 2 for a, b in zip(left, right, strict=True))
    left_norm = math.sqrt(sum(a * a for a in left))
    right_norm = math.sqrt(sum(b * b for b in right))
    if left_norm == 0.0 or right_norm == 0.0:
        return 0.0
    return dot / (left_norm * right_norm)


def _project_row(
    row: Mapping[str, object], output_fields: Sequence[str], primary_key: str
) -> dict[str, object]:
    """按输出字段投影实体记录并保留主键字段。

    Args: row, output_fields, primary_key。
    """
    if not output_fields:
        return dict(row)
    selected = {
        field_name: row[field_name]
        for field_name in output_fields
        if field_name in row
    }
    if primary_key in row and primary_key not in selected:
        selected[primary_key] = row[primary_key]
    return selected


class InMemoryMilvusTransport:
    """模拟 Milvus 2.5 RESTful API v2 建库、建集合、索引与检索语义的传输层。"""

    def __init__(
        self,
        *,
        initial_databases: Sequence[str] = ("default",),
    ) -> None:
        """初始化内存数据库状态与可选故障注入表。Args: initial_databases。"""
        self.databases: dict[str, dict[str, _StoredCollection]] = {
            name: {} for name in initial_databases
        }
        self.requests: list[RecordedMilvusRequest] = []
        self.endpoint_failures: dict[str, BaseException | tuple[int, bytes]] = (
            {}
        )
        self.is_closed: bool = False

    async def post(
        self,
        url: str,
        *,
        payload: Mapping[str, object],
        headers: Mapping[str, str],
        timeout_s: float,
    ) -> tuple[int, bytes]:
        """按 REST v2 路径分派请求并支持针对单个端点的故障注入。

        Args: url, payload, headers, timeout_s。
        """
        endpoint = "/" + url.split("://", 1)[-1].split("/", 1)[-1]
        self.requests.append(
            RecordedMilvusRequest(
                url=url,
                endpoint=endpoint,
                payload=dict(payload),
                headers=dict(headers),
                timeout_s=timeout_s,
            )
        )
        injected = self.endpoint_failures.get(endpoint)
        if injected is not None:
            if isinstance(injected, BaseException):
                raise injected
            return injected
        handlers: dict[
            str, Callable[[Mapping[str, object]], tuple[int, bytes]]
        ] = {
            "/v2/vectordb/databases/list": self._handle_list_databases,
            "/v2/vectordb/databases/create": self._handle_create_database,
            "/v2/vectordb/collections/list": self._handle_list_collections,
            "/v2/vectordb/collections/has": self._handle_has_collection,
            "/v2/vectordb/collections/create": self._handle_create_collection,
            "/v2/vectordb/collections/describe": (
                self._handle_describe_collection
            ),
            "/v2/vectordb/collections/drop": self._handle_drop_collection,
            "/v2/vectordb/collections/get_load_state": (
                self._handle_get_load_state
            ),
            "/v2/vectordb/collections/load": self._handle_load_collection,
            "/v2/vectordb/indexes/create": self._handle_create_indexes,
            "/v2/vectordb/entities/upsert": self._handle_upsert,
            "/v2/vectordb/entities/get": self._handle_get,
            "/v2/vectordb/entities/query": self._handle_query,
            "/v2/vectordb/entities/search": self._handle_search,
            "/v2/vectordb/entities/delete": self._handle_delete,
        }
        handler = handlers.get(endpoint)
        if handler is None:
            return json_response(
                code=1, message=f"unknown endpoint {endpoint}", status_code=404
            )
        return handler(payload)

    async def aclose(self) -> None:
        """标记传输层已关闭。"""
        self.is_closed = True

    def _resolve_db(
        self, payload: Mapping[str, object]
    ) -> tuple[dict[str, _StoredCollection] | None, tuple[int, bytes] | None]:
        """定位请求绑定的逻辑数据库，缺失时返回错误响应。Args: payload。"""
        db_name = str(payload.get("dbName") or "default")
        collections = self.databases.get(db_name)
        if collections is None:
            return None, json_response(
                code=800, message=f"database not found: {db_name}"
            )
        return collections, None

    def _resolve_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[_StoredCollection | None, tuple[int, bytes] | None]:
        """定位请求目标集合，缺失时返回集合不存在响应。Args: payload。"""
        collections, db_error = self._resolve_db(payload)
        if db_error is not None or collections is None:
            return None, db_error
        name = str(payload.get("collectionName") or "")
        stored = collections.get(name)
        if stored is None:
            return None, json_response(
                code=100, message=f"collection not found: {name}"
            )
        return stored, None

    def _handle_list_databases(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """返回全部已登记的逻辑数据库名称。Args: payload。"""
        del payload
        return json_response(code=0, data=sorted(self.databases))

    def _handle_create_database(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """创建指定逻辑数据库，已存在时返回冲突提示。Args: payload。"""
        db_name = str(payload["dbName"])
        if db_name in self.databases:
            return json_response(
                code=1, message=f"database already exist: {db_name}"
            )
        self.databases[db_name] = {}
        return json_response(code=0, data={})

    def _handle_list_collections(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """返回逻辑数据库中的全部集合名称。Args: payload。"""
        collections, error = self._resolve_db(payload)
        if error is not None or collections is None:
            return error or json_response(code=800, message="db missing")
        return json_response(code=0, data=sorted(collections))

    def _handle_has_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """检查目标集合是否存在于逻辑数据库中。Args: payload。"""
        collections, error = self._resolve_db(payload)
        if error is not None or collections is None:
            return error or json_response(code=800, message="db missing")
        return json_response(
            code=0, data={"has": str(payload["collectionName"]) in collections}
        )

    def _handle_create_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """按模式定义登记新集合。Args: payload。"""
        collections, error = self._resolve_db(payload)
        if error is not None or collections is None:
            return error or json_response(code=800, message="db missing")
        name = str(payload["collectionName"])
        if name in collections:
            return json_response(
                code=1, message=f"collection already exist: {name}"
            )
        schema = cast("dict[str, object]", payload["schema"])
        fields = cast("list[dict[str, object]]", schema["fields"])
        primary_key = next(
            str(item["fieldName"]) for item in fields if item.get("isPrimary")
        )
        collections[name] = _StoredCollection(
            name=name, primary_key=primary_key, schema=schema
        )
        return json_response(code=0, data={})

    def _handle_describe_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """返回集合字段列表及主键标记描述。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        raw_fields = cast("list[dict[str, object]]", stored.schema["fields"])
        described = [
            {
                "name": item["fieldName"],
                "type": item["dataType"],
                "primaryKey": bool(item.get("isPrimary", False)),
            }
            for item in raw_fields
        ]
        return json_response(
            code=0, data={"collectionName": stored.name, "fields": described}
        )

    def _handle_drop_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """删除目标集合。Args: payload。"""
        collections, error = self._resolve_db(payload)
        if error is not None or collections is None:
            return error or json_response(code=800, message="db missing")
        name = str(payload["collectionName"])
        if name not in collections:
            return json_response(
                code=100, message=f"collection not found: {name}"
            )
        collections.pop(name)
        return json_response(code=0, data={})

    def _handle_get_load_state(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """返回目标集合当前内存加载状态。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        state = "LoadStateLoaded" if stored.is_loaded else "LoadStateNotLoad"
        return json_response(code=0, data={"loadState": state})

    def _handle_load_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """将目标集合切换为已加载态。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        stored.is_loaded = True
        return json_response(code=0, data={})

    def _handle_create_indexes(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """幂等登记集合向量与标量索引定义。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        incoming = cast("list[dict[str, object]]", payload["indexParams"])
        existing_names = {str(item["indexName"]) for item in stored.indexes}
        for index_item in incoming:
            if str(index_item["indexName"]) not in existing_names:
                stored.indexes.append(dict(index_item))
        return json_response(code=0, data={})

    def _handle_upsert(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """按主键覆盖写入实体并返回写入计数。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        rows = cast("list[dict[str, object]]", payload["data"])
        for row in rows:
            stored.rows[str(row[stored.primary_key])] = dict(row)
        return json_response(code=0, data={"upsertCount": len(rows)})

    def _handle_get(self, payload: Mapping[str, object]) -> tuple[int, bytes]:
        """按主键批量读取实体记录。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        ids = [str(item) for item in cast("list[object]", payload["id"])]
        output_fields = [
            str(item)
            for item in cast("list[object]", payload.get("outputFields", []))
        ]
        found = [
            _project_row(stored.rows[key], output_fields, stored.primary_key)
            for key in ids
            if key in stored.rows
        ]
        return json_response(code=0, data=found)

    def _handle_query(self, payload: Mapping[str, object]) -> tuple[int, bytes]:
        """按过滤表达式执行标量查询或 count(*) 统计。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        filter_expr = str(payload.get("filter") or "")
        output_fields = [
            str(item)
            for item in cast("list[object]", payload.get("outputFields", []))
        ]
        matched = [
            row
            for row in stored.rows.values()
            if _matches_filter(row, filter_expr)
        ]
        if output_fields == ["count(*)"]:
            return json_response(code=0, data=[{"count(*)": len(matched)}])
        offset = int(cast("int", payload.get("offset") or 0))
        limit = payload.get("limit")
        sliced = (
            matched[offset : offset + int(cast("int", limit))]
            if limit is not None
            else matched[offset:]
        )
        return json_response(
            code=0,
            data=[
                _project_row(row, output_fields, stored.primary_key)
                for row in sliced
            ],
        )

    def _handle_search(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """按过滤表达式与度量执行近邻检索并排序返回。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        query_vector = cast("list[list[float]]", payload["data"])[0]
        anns_field = str(payload["annsField"])
        limit = int(cast("int", payload["limit"]))
        filter_expr = str(payload.get("filter") or "")
        output_fields = [
            str(item)
            for item in cast("list[object]", payload.get("outputFields", []))
        ]
        search_params = cast(
            "dict[str, object]", payload.get("searchParams", {})
        )
        metric_type = str(search_params.get("metricType", "COSINE"))
        scored: list[tuple[float, dict[str, object]]] = []
        for row in stored.rows.values():
            if not _matches_filter(row, filter_expr):
                continue
            target_vector = cast("Sequence[float]", row[anns_field])
            score = _vector_score(query_vector, target_vector, metric_type)
            scored.append((score, row))
        scored.sort(key=lambda pair: pair[0], reverse=(metric_type != "L2"))
        hits: list[dict[str, object]] = []
        for score, row in scored[:limit]:
            projected = {
                field_name: row[field_name]
                for field_name in output_fields
                if field_name in row
            }
            hits.append(
                {
                    stored.primary_key: str(row[stored.primary_key]),
                    "distance": score,
                    **projected,
                }
            )
        return json_response(code=0, data=hits)

    def _handle_delete(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """按过滤条件删除匹配实体并返回删除条数。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        filter_expr = str(payload.get("filter") or "")
        to_remove = [
            key
            for key, row in stored.rows.items()
            if _matches_filter(row, filter_expr)
        ]
        for key in to_remove:
            stored.rows.pop(key)
        return json_response(code=0, data={"deleteCount": len(to_remove)})


def probe_milvus_port(
    host: str, port: int, *, timeout_s: float = _PROBE_TIMEOUT_S
) -> bool:
    """探测指定 Milvus 服务端口是否可连通。

    Args: host, port, timeout_s。
    """
    try:
        with socket.create_connection((host, port), timeout=timeout_s):
            return True
    except OSError:
        return False


@asynccontextmanager
async def open_milvus_test_client(
    *, db_prefix: str
) -> AsyncGenerator[tuple[AsyncMilvusClient, bool]]:
    """探测实时 Milvus 或回退至内存假件，并在退出时清理测试集合。

    Args: db_prefix。
    """
    host = os.environ.get("MILVUS_TEST_HOST", _DEFAULT_HOST)
    port = int(os.environ.get("MILVUS_TEST_PORT", str(_DEFAULT_PORT)))
    require_live = os.environ.get("MILVUS_REQUIRE_LIVE", "0") == "1"
    is_live = probe_milvus_port(host, port)
    if require_live and not is_live:
        raise AssertionError(f"MILVUS_REQUIRE_LIVE=1 但 {host}:{port} 不可达")
    db_name = f"{db_prefix}_{uuid.uuid4().hex[:10]}"
    if is_live:
        root_client = AsyncMilvusClient(dsn=f"milvus+http://{host}:{port}")
        try:
            await root_client.ensure_database(db_name)
        finally:
            await root_client.dispose()
        client = AsyncMilvusClient(dsn=f"milvus+http://{host}:{port}/{db_name}")
    else:
        transport = InMemoryMilvusTransport(
            initial_databases=("default", db_name)
        )
        client = AsyncMilvusClient(
            dsn=f"milvus+http://{host}:{port}/{db_name}",
            transport=transport,
        )
    try:
        yield client, is_live
    finally:
        try:
            for collection in await client.list_collections():
                await client.drop_collection(collection)
        finally:
            await client.dispose()


@asynccontextmanager
async def open_milvus_test_pair(
    *, db_prefix: str
) -> AsyncGenerator[tuple[AsyncMilvusClient, AsyncMilvusClient, bool]]:
    """打开共享同一库的写入客户端与未预热独立读取客户端，退出时清理集合。

    Args: db_prefix。
    """
    host = os.environ.get("MILVUS_TEST_HOST", _DEFAULT_HOST)
    port = int(os.environ.get("MILVUS_TEST_PORT", str(_DEFAULT_PORT)))
    require_live = os.environ.get("MILVUS_REQUIRE_LIVE", "0") == "1"
    is_live = probe_milvus_port(host, port)
    if require_live and not is_live:
        raise AssertionError(f"MILVUS_REQUIRE_LIVE=1 但 {host}:{port} 不可达")
    db_name = f"{db_prefix}_{uuid.uuid4().hex[:10]}"
    dsn = f"milvus+http://{host}:{port}/{db_name}"
    if is_live:
        root_client = AsyncMilvusClient(dsn=f"milvus+http://{host}:{port}")
        try:
            await root_client.ensure_database(db_name)
        finally:
            await root_client.dispose()
        writer = AsyncMilvusClient(dsn=dsn)
        reader = AsyncMilvusClient(dsn=dsn)
    else:
        transport = InMemoryMilvusTransport(
            initial_databases=("default", db_name)
        )
        writer = AsyncMilvusClient(dsn=dsn, transport=transport)
        reader = AsyncMilvusClient(dsn=dsn, transport=transport)
    try:
        yield writer, reader, is_live
    finally:
        try:
            for collection in await writer.list_collections():
                await writer.drop_collection(collection)
        finally:
            await reader.dispose()
            await writer.dispose()
