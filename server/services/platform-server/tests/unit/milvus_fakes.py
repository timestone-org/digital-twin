"""提供平台点位向量测试使用的有状态内存 Milvus REST v2 传输层假件。"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import cast

from lib.db import AsyncMilvusClient, PoolProfile

_EQ_CLAUSE = re.compile(  # 标量比较过滤子句匹配模式
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(==|!=|<=|>=|<|>)\s*(.+?)\s*$"
)
_IN_CLAUSE = re.compile(  # 集合包含过滤子句匹配模式
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s+in\s+\[(.*)\]\s*$"
)
_TEST_POOL = PoolProfile(  # 单元测试用 Milvus 连接池预算
    pool_size=2,
    max_overflow=0,
    connect_timeout_s=2.0,
    statement_timeout_ms=5000,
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
    """记录单次发往 Milvus 假传输层的完整请求明细。"""

    url: str
    endpoint: str
    payload: dict[str, object]
    headers: dict[str, str]
    timeout_s: float


def _empty_index_records() -> list[dict[str, object]]:
    """返回空的索引定义列表。"""
    return []


def _empty_row_map() -> dict[str, dict[str, object]]:
    """返回空的实体主键映射。"""
    return {}


@dataclass
class _StoredCollection:
    """保存内存 Milvus 假件中单个集合的模式、维度、索引、加载态与数据行。"""

    name: str
    primary_key: str
    schema: dict[str, object]
    vector_dims: dict[str, int]
    indexes: list[dict[str, object]] = field(
        default_factory=_empty_index_records
    )
    rows: dict[str, dict[str, object]] = field(default_factory=_empty_row_map)
    is_loaded: bool = False


def _parse_literal(raw: str) -> object:
    """将过滤表达式字面量解析为标量值。Args: raw。"""
    stripped = raw.strip()
    if stripped == "true":
        return True
    if stripped == "false":
        return False
    if stripped.startswith('"') and stripped.endswith('"'):
        return json.loads(stripped)
    return int(stripped)


def _compare_scalar(left: object, operator: str, right: object) -> bool:
    """按给定比较运算符判定标量过滤子句是否成立。

    Args: left, operator, right。
    """
    if operator in ("==", "!="):
        return (left == right) if operator == "==" else (left != right)
    if not isinstance(left, int | float) or not isinstance(right, int | float):
        return False
    comparators: dict[str, bool] = {
        "<": left < right,
        "<=": left <= right,
        ">": left > right,
        ">=": left >= right,
    }
    return comparators.get(operator, False)


def _matches_clause(row: Mapping[str, object], clause: str) -> bool:
    """判定单条记录是否匹配单个标量过滤子句。Args: row, clause。"""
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
        field_name = eq_match.group(1)
        operator = eq_match.group(2)
        expected = _parse_literal(eq_match.group(3))
        return _compare_scalar(row.get(field_name), operator, expected)
    return True


def _matches_filter(row: Mapping[str, object], filter_expr: str) -> bool:
    """判定单条记录是否满足由 and 连接的复合过滤表达式。

    Args: row, filter_expr。
    """
    if not filter_expr.strip():
        return True
    clauses = filter_expr.split(" and ")
    return all(_matches_clause(row, clause) for clause in clauses)


def _vector_score(
    left: Sequence[float], right: Sequence[float], metric_type: str
) -> float:
    """按指定距离度量计算两个等长浮点向量之间的相似度或距离分数。

    Args: left, right, metric_type。
    """
    dot = sum(first * second for first, second in zip(left, right, strict=True))
    if metric_type == "IP":
        return dot
    if metric_type == "L2":
        return sum(
            (first - second) ** 2
            for first, second in zip(left, right, strict=True)
        )
    left_norm = math.sqrt(sum(component * component for component in left))
    right_norm = math.sqrt(sum(component * component for component in right))
    if left_norm == 0.0 or right_norm == 0.0:
        return 0.0
    return dot / (left_norm * right_norm)


def _project_row(
    row: Mapping[str, object], output_fields: Sequence[str], primary_key: str
) -> dict[str, object]:
    """按输出字段裁剪实体记录并始终保留主键字段。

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


RequestHook = Callable[
    [RecordedMilvusRequest], tuple[int, bytes] | BaseException | None
]


class InMemoryMilvusTransport:
    """有状态内存 Milvus RESTful API v2 传输层假件，支持可选故障注入。"""

    def __init__(
        self,
        *,
        initial_databases: Sequence[str] = ("default", "digitaltwin"),
        on_request: RequestHook | None = None,
    ) -> None:
        """初始化逻辑数据库存储、请求日志与可选拦截钩子。

        Args: initial_databases, on_request。
        """
        self.databases: dict[str, dict[str, _StoredCollection]] = {
            name: {} for name in initial_databases
        }
        self.on_request = on_request
        self.requests: list[RecordedMilvusRequest] = []
        self.is_closed: bool = False

    def collection_rows(
        self, collection_name: str, *, db_name: str = "digitaltwin"
    ) -> dict[str, dict[str, object]]:
        """返回指定逻辑库与集合下的当前实体主键映射副本。

        Args: collection_name, db_name。
        """
        stored = self.databases.get(db_name, {}).get(collection_name)
        if stored is None:
            return {}
        return {key: dict(row) for key, row in stored.rows.items()}

    async def post(
        self,
        url: str,
        *,
        payload: Mapping[str, object],
        headers: Mapping[str, str],
        timeout_s: float,
    ) -> tuple[int, bytes]:
        """分派 REST v2 请求至内存实现，允许测试钩子优先拦截。

        Args: url, payload, headers, timeout_s。
        """
        endpoint = "/" + url.split("://", 1)[-1].split("/", 1)[-1]
        recorded = RecordedMilvusRequest(
            url=url,
            endpoint=endpoint,
            payload=dict(payload),
            headers=dict(headers),
            timeout_s=timeout_s,
        )
        self.requests.append(recorded)
        if self.on_request is not None:
            override = self.on_request(recorded)
            if isinstance(override, BaseException):
                raise override
            if override is not None:
                return override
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
        """解析逻辑数据库映射，库不存在时返回错误响应。Args: payload。"""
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
        """解析集合对象，缺失时返回集合不存在响应。Args: payload。"""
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
        """列出全部逻辑数据库名称。Args: payload。"""
        return json_response(code=0, data=sorted(self.databases))

    def _handle_create_database(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """创建逻辑数据库并在已存在时返回冲突错误。Args: payload。"""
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
        """列出指定数据库中的全部集合名称。Args: payload。"""
        collections, error = self._resolve_db(payload)
        if error is not None or collections is None:
            return error or json_response(code=800, message="db missing")
        return json_response(code=0, data=sorted(collections))

    def _handle_has_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """检查集合是否已存在。Args: payload。"""
        collections, error = self._resolve_db(payload)
        if error is not None or collections is None:
            return error or json_response(code=800, message="db missing")
        name = str(payload["collectionName"])
        return json_response(code=0, data={"has": name in collections})

    def _handle_create_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """创建集合并记录主键与向量维度定义。Args: payload。"""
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
        vector_dims: dict[str, int] = {}
        for item in fields:
            if item.get("dataType") == "FloatVector":
                params = cast(
                    "dict[str, object]", item.get("elementTypeParams", {})
                )
                vector_dims[str(item["fieldName"])] = int(
                    cast("int", params["dim"])
                )
        collections[name] = _StoredCollection(
            name=name,
            primary_key=primary_key,
            schema=schema,
            vector_dims=vector_dims,
        )
        return json_response(code=0, data={})

    def _handle_describe_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """返回集合字段结构与主键元数据。Args: payload。"""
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
        """删除集合，不存在时返回 100 错误码。Args: payload。"""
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
        """返回集合当前加载状态。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        state = "LoadStateLoaded" if stored.is_loaded else "LoadStateNotLoad"
        return json_response(code=0, data={"loadState": state})

    def _handle_load_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """标记集合为已加载状态。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        stored.is_loaded = True
        return json_response(code=0, data={})

    def _handle_create_indexes(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """幂等登记集合索引配置。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        incoming = cast("list[dict[str, object]]", payload["indexParams"])
        existing = {str(item["indexName"]) for item in stored.indexes}
        for item in incoming:
            if str(item["indexName"]) not in existing:
                stored.indexes.append(dict(item))
        return json_response(code=0, data={})

    def _handle_upsert(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """校验向量维度并按主键幂等覆盖实体行。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        rows = cast("list[dict[str, object]]", payload["data"])
        for row in rows:
            for field_name, expected_dim in stored.vector_dims.items():
                raw_vec = cast("Sequence[float]", row.get(field_name, ()))
                if len(raw_vec) != expected_dim:
                    return json_response(
                        code=1100,
                        message=(
                            f"invalid dimension for {field_name}: "
                            f"got {len(raw_vec)}, expected {expected_dim}"
                        ),
                    )
            key = str(row[stored.primary_key])
            stored.rows[key] = dict(row)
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
        """执行标量过滤查询或 count(*) 统计。Args: payload。"""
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
        projected = [
            _project_row(row, output_fields, stored.primary_key)
            for row in sliced
        ]
        return json_response(code=0, data=projected)

    def _handle_search(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """执行带维度校验、标量过滤与距离度量的近邻检索。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        vectors = cast("list[list[float]]", payload["data"])
        query_vector = vectors[0]
        anns_field = str(payload["annsField"])
        expected_dim = stored.vector_dims.get(anns_field)
        if expected_dim is not None and len(query_vector) != expected_dim:
            return json_response(
                code=1100,
                message=(
                    f"invalid query dimension: got {len(query_vector)}, "
                    f"expected {expected_dim}"
                ),
            )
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
        scored.sort(
            key=lambda pair: (
                -pair[0] if metric_type != "L2" else pair[0],
                str(pair[1][stored.primary_key]),
            )
        )
        hits: list[dict[str, object]] = []
        for score, row in scored[:limit]:
            projected = {
                field_name: row[field_name]
                for field_name in output_fields
                if field_name in row
            }
            hits.append(
                {
                    **projected,
                    stored.primary_key: str(row[stored.primary_key]),
                    "distance": score,
                }
            )
        return json_response(code=0, data=hits)

    def _handle_delete(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """按过滤条件删除匹配实体并返回删除计数。Args: payload。"""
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


def build_in_memory_milvus_client(
    *,
    db_name: str = "digitaltwin",
    on_request: RequestHook | None = None,
) -> tuple[AsyncMilvusClient, InMemoryMilvusTransport]:
    """创建绑定内存传输层的异步 Milvus 客户端供单元与离线集成测试使用。

    Args: db_name, on_request。
    """
    transport = InMemoryMilvusTransport(
        initial_databases=("default", db_name), on_request=on_request
    )
    client = AsyncMilvusClient(
        dsn=f"milvus+http://127.0.0.1:19530/{db_name}",
        profile=_TEST_POOL,
        transport=transport,
    )
    return client, transport


__all__ = [
    "InMemoryMilvusTransport",
    "RecordedMilvusRequest",
    "RequestHook",
    "build_in_memory_milvus_client",
    "json_response",
]
