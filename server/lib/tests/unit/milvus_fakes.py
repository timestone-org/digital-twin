"""提供 Milvus 异步客户端单元测试使用的可编程与内存 REST v2 传输层假件。"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import cast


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
    """记录单次发往 Milvus 传输层的完整请求元数据。"""

    url: str
    endpoint: str
    payload: dict[str, object]
    headers: dict[str, str]
    timeout_s: float


class QueuedMilvusTransport:
    """按预设队列产出状态码、响应字节或异常的可编程假传输层。"""

    def __init__(
        self,
        outcomes: Sequence[
            tuple[int, bytes]
            | BaseException
            | Callable[[RecordedMilvusRequest], tuple[int, bytes]]
        ] = (),
    ) -> None:
        """初始化假传输层及预设响应队列。Args: outcomes。"""
        self._outcomes = list(outcomes)
        self.requests: list[RecordedMilvusRequest] = []
        self.is_closed: bool = False
        self.close_count = 0

    def enqueue(
        self,
        *items: (
            tuple[int, bytes]
            | BaseException
            | Callable[[RecordedMilvusRequest], tuple[int, bytes]]
        ),
    ) -> None:
        """向队列尾部追加新的响应项或异常。Args: items。"""
        self._outcomes.extend(items)

    async def post(
        self,
        url: str,
        *,
        payload: Mapping[str, object],
        headers: Mapping[str, str],
        timeout_s: float,
    ) -> tuple[int, bytes]:
        """记录请求并按队列顺序返回预设结果或抛出异常。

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
        if not self._outcomes:
            return json_response(code=0, data={})
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        if callable(outcome):
            return outcome(recorded)
        return outcome

    async def aclose(self) -> None:
        """标记传输层已关闭并递增关闭计数。"""
        self.is_closed = True
        self.close_count += 1


def _empty_string_list() -> list[dict[str, object]]:
    """返回空的字典列表。"""
    return []


def _empty_row_store() -> dict[str, dict[str, object]]:
    """返回空的实体主键映射存储。"""
    return {}


@dataclass
class _StoredCollection:
    """保存内存 Milvus 假件中单个集合的模式、索引、加载态与实体行。"""

    name: str
    primary_key: str
    schema: dict[str, object]
    indexes: list[dict[str, object]] = field(default_factory=_empty_string_list)
    rows: dict[str, dict[str, object]] = field(default_factory=_empty_row_store)
    is_loaded: bool = False
    remaining_loading_polls: int = 0


_EQ_CLAUSE = re.compile(  # 标量等值过滤子句匹配模式
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*==\s*(.+?)\s*$"
)
_IN_CLAUSE = re.compile(  # 集合包含过滤子句匹配模式
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s+in\s+\[(.*)\]\s*$"
)


def _parse_literal(raw: str) -> object:
    """将简单过滤表达式字面量解析为 Python 标量值。Args: raw。"""
    stripped = raw.strip()
    if stripped == "true":
        return True
    if stripped == "false":
        return False
    if stripped.startswith('"') and stripped.endswith('"'):
        return json.loads(stripped)
    return int(stripped)


def _matches_clause(row: Mapping[str, object], clause: str) -> bool:
    """判定单条记录是否匹配单个简单过滤子句。Args: row, clause。"""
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
        return row.get(field_name) == _parse_literal(eq_match.group(2))
    return True


def _matches_filter(row: Mapping[str, object], filter_expr: str) -> bool:
    """判定单条记录是否满足由 and 连接的过滤表达式。Args: row, filter_expr。"""
    if not filter_expr.strip():
        return True
    clauses = filter_expr.split(" and ")
    return all(_matches_clause(row, clause) for clause in clauses)


def _vector_score(
    left: Sequence[float], right: Sequence[float], metric_type: str
) -> float:
    """按指定距离度量计算两个浮点向量之间的相似度或距离分数。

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
    """按输出字段裁剪记录字典并始终保留主键字段。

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
    """模拟 Milvus 2.5 RESTful API v2 常用建库、建集合、批写与检索语义。"""

    def __init__(
        self,
        *,
        initial_databases: Sequence[str] = ("default",),
        load_polls_before_ready: int = 0,
        is_returning_empty_delete_data: bool = False,
    ) -> None:
        """初始化内存 Milvus 状态与可调模拟选项。

        Args: initial_databases, load_polls_before_ready,
            is_returning_empty_delete_data。
        """
        self.databases: dict[str, dict[str, _StoredCollection]] = {
            name: {} for name in initial_databases
        }
        self.load_polls_before_ready = load_polls_before_ready
        self.is_returning_empty_delete_data = is_returning_empty_delete_data
        self.requests: list[RecordedMilvusRequest] = []
        self.is_closed: bool = False

    async def post(
        self,
        url: str,
        *,
        payload: Mapping[str, object],
        headers: Mapping[str, str],
        timeout_s: float,
    ) -> tuple[int, bytes]:
        """按 REST v2 路径分派至内存实现并记录请求明细。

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
        """标记内存传输层已关闭。"""
        self.is_closed = True

    def _resolve_db(
        self, payload: Mapping[str, object]
    ) -> tuple[dict[str, _StoredCollection] | None, tuple[int, bytes] | None]:
        """解析请求绑定的数据库映射，库不存在时返回错误响应。Args: payload。"""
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
        """解析请求指向的集合对象，缺失时返回对应错误响应。Args: payload。"""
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
        """返回已存在的全部逻辑数据库名称。Args: payload。"""
        return json_response(code=0, data=sorted(self.databases))

    def _handle_create_database(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """创建指定逻辑数据库，已存在时返回冲突错误。Args: payload。"""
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
        """返回指定逻辑数据库中的全部集合名称。Args: payload。"""
        collections, error = self._resolve_db(payload)
        if error is not None or collections is None:
            return error or json_response(code=800, message="db missing")
        return json_response(code=0, data=sorted(collections))

    def _handle_has_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """返回目标集合是否已存在于逻辑数据库中。Args: payload。"""
        collections, error = self._resolve_db(payload)
        if error is not None or collections is None:
            return error or json_response(code=800, message="db missing")
        name = str(payload["collectionName"])
        return json_response(code=0, data={"has": name in collections})

    def _handle_create_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """在目标数据库中登记新集合及字段模式。Args: payload。"""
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
            name=name,
            primary_key=primary_key,
            schema=schema,
            remaining_loading_polls=self.load_polls_before_ready,
        )
        return json_response(code=0, data={})

    def _handle_describe_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """返回集合字段与主键元数据描述。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        raw_fields = cast("list[dict[str, object]]", stored.schema["fields"])
        described_fields = [
            {
                "name": item["fieldName"],
                "type": item["dataType"],
                "primaryKey": bool(item.get("isPrimary", False)),
            }
            for item in raw_fields
        ]
        return json_response(
            code=0,
            data={"collectionName": stored.name, "fields": described_fields},
        )

    def _handle_drop_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """从逻辑数据库中删除集合。Args: payload。"""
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
        """返回集合当前加载态，并在模拟异步加载时递减剩余轮询次数。

        Args: payload。
        """
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        if stored.is_loaded:
            if stored.remaining_loading_polls > 0:
                stored.remaining_loading_polls -= 1
                return json_response(
                    code=0, data={"loadState": "LoadStateLoading"}
                )
            return json_response(code=0, data={"loadState": "LoadStateLoaded"})
        return json_response(code=0, data={"loadState": "LoadStateNotLoad"})

    def _handle_load_collection(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """将集合标记为已触发加载。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        stored.is_loaded = True
        return json_response(code=0, data={})

    def _handle_create_indexes(
        self, payload: Mapping[str, object]
    ) -> tuple[int, bytes]:
        """为集合登记索引配置列表。Args: payload。"""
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
        """按主键覆盖写入实体行并返回写入条数。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        rows = cast("list[dict[str, object]]", payload["data"])
        for row in rows:
            key = str(row[stored.primary_key])
            stored.rows[key] = dict(row)
        return json_response(code=0, data={"upsertCount": len(rows)})

    def _handle_get(self, payload: Mapping[str, object]) -> tuple[int, bytes]:
        """按主键列表读取实体行并按输出字段裁剪。Args: payload。"""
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
        """执行带过滤与距离度量的向量近邻检索。Args: payload。"""
        stored, error = self._resolve_collection(payload)
        if error is not None or stored is None:
            return error or json_response(code=100, message="missing")
        vectors = cast("list[list[float]]", payload["data"])
        query_vector = vectors[0]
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
        """按过滤条件删除匹配实体并返回删除计数或空对象。Args: payload。"""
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
        if self.is_returning_empty_delete_data:
            return json_response(code=0, data={})
        return json_response(code=0, data={"deleteCount": len(to_remove)})
