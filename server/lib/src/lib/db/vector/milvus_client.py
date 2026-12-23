"""提供基于 Milvus RESTful API v2 的纯异步连接复用客户端。"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from typing import cast

from lib.db.dialects.protocol import DEFAULT_POOL, PoolProfile
from lib.db.vector.milvus_protocol import (
    MilvusCollectionSpec,
    MilvusConsistencyLevel,
    MilvusError,
    MilvusErrorKind,
    MilvusHttpTransportProtocol,
    MilvusSearchHit,
    MilvusSearchOptions,
    classify_milvus_error,
    milvus_in_filter,
    parse_milvus_dsn,
    validate_milvus_ident,
)
from lib.db.vector.milvus_transport import (
    COUNT_OUTPUT_FIELDS,
    HttpxMilvusTransport,
    build_create_collection_payload,
    build_index_param,
    build_query_payload,
    build_request_headers,
    build_search_payload,
    chunk_sequence,
    coerce_int,
    decode_json_object,
    extract_delete_count,
    extract_primary_key_from_describe,
    extract_row_dicts,
    extract_string_list,
    extract_upsert_count,
    format_error_message,
    needs_primary_key_resolution,
    parse_search_hits,
    unwrap_envelope,
)
from lib.logging.logger import get_logger

_logger = get_logger("lib.db.milvus")

_HttpxMilvusTransport = HttpxMilvusTransport  # 惰性 httpx 传输层内部别名
_WRITE_BATCH_SIZE = 500  # 单次批量写入、读取与按主键删除条数上限
_LOAD_POLL_INTERVAL_S = 0.1  # 集合加载状态轮询间隔秒数
_LOAD_POLL_TIMEOUT_S = 30.0  # 集合加载状态等待超时秒数
_LOAD_STATE_LOADED = "LoadStateLoaded"  # 集合已完成加载的状态字面量


class AsyncMilvusClient:
    """提供基于 Milvus RESTful API v2 的纯异步连接复用客户端。"""

    def __init__(
        self,
        *,
        dsn: str,
        profile: PoolProfile = DEFAULT_POOL,
        search_consistency_level: MilvusConsistencyLevel = "Strong",
        transport: MilvusHttpTransportProtocol | None = None,
    ) -> None:
        """初始化 Milvus 异步客户端、端点解析结果与传输层。

        Args: dsn, profile, search_consistency_level, transport。
        """
        parsed = parse_milvus_dsn(dsn)
        self._base_url = parsed.base_url
        self._token = parsed.token
        self._database = parsed.database
        self._profile = profile
        self._default_timeout_s = max(
            1.0, profile.statement_timeout_ms / 1000.0
        )
        self._search_consistency_level: MilvusConsistencyLevel = (
            search_consistency_level
        )
        self._transport: MilvusHttpTransportProtocol = (
            transport
            if transport is not None
            else _HttpxMilvusTransport(profile=profile)
        )
        self._ensured_collections: set[str] = set()
        self._pk_fields: dict[str, str] = {}
        self._ensure_lock = asyncio.Lock()
        self._is_closed: bool = False

    @property
    def database(self) -> str:
        """返回客户端绑定的目标逻辑数据库名称（根连接时为空字符串）。"""
        return self._database

    async def ping(self) -> bool:
        """检测 Milvus 服务连通性，客户端已关闭或不可达时返回 False。"""
        if self._is_closed:
            return False
        endpoint = (
            "/v2/vectordb/databases/list"
            if not self._database
            else "/v2/vectordb/collections/list"
        )
        try:
            await self._request_api(
                endpoint,
                {},
                is_write=False,
                timeout_s=self._profile.connect_timeout_s,
                use_database=bool(self._database),
            )
        except Exception as error:
            _logger.warning(
                "milvus_ping_failed", "Milvus 服务不可达", error=error
            )
            return False
        return True

    async def dispose(self) -> None:
        """关闭客户端、清空本地缓存并释放底层异步 HTTP 连接池。"""
        if self._is_closed:
            return
        self._is_closed = True
        self._ensured_collections.clear()
        self._pk_fields.clear()
        await self._transport.aclose()

    async def list_databases(self) -> list[str]:
        """列出当前 Milvus 实例中的全部逻辑数据库名称。"""
        data = await self._request_api(
            "/v2/vectordb/databases/list",
            {},
            is_write=False,
            use_database=False,
        )
        return extract_string_list(data)

    async def ensure_database(self, db_name: str) -> None:
        """幂等创建指定逻辑数据库。Args: db_name。"""
        self._ensure_open()
        validate_milvus_ident(db_name)
        if db_name in await self.list_databases():
            return
        await self._request_api(
            "/v2/vectordb/databases/create",
            {"dbName": db_name},
            is_write=True,
            use_database=False,
            allow_already_exists=True,
        )

    async def list_collections(self) -> list[str]:
        """列出当前绑定逻辑数据库中的全部集合名称。"""
        data = await self._request_api(
            "/v2/vectordb/collections/list", {}, is_write=False
        )
        return extract_string_list(data)

    async def has_collection(self, collection_name: str) -> bool:
        """判断当前逻辑数据库中是否存在目标集合。Args: collection_name。"""
        validate_milvus_ident(collection_name)
        data = await self._request_api(
            "/v2/vectordb/collections/has",
            {"collectionName": collection_name},
            is_write=False,
        )
        if not isinstance(data, Mapping):
            return False
        return bool(cast("Mapping[str, object]", data).get("has", False))

    async def describe_collection(
        self, collection_name: str
    ) -> dict[str, object]:
        """查询目标集合的模式详情并缓存其主键字段名。Args: collection_name。"""
        validate_milvus_ident(collection_name)
        data = await self._request_api(
            "/v2/vectordb/collections/describe",
            {"collectionName": collection_name},
            is_write=False,
        )
        description = (
            dict(cast("Mapping[str, object]", data))
            if isinstance(data, Mapping)
            else {}
        )
        primary_key = extract_primary_key_from_describe(description)
        if primary_key is not None:
            self._pk_fields[collection_name] = primary_key
        return description

    async def ensure_collection(self, spec: MilvusCollectionSpec) -> bool:
        """幂等确保集合、索引与加载态就绪，新建时返回 True。Args: spec。"""
        self._ensure_open()
        if spec.name in self._ensured_collections:
            return False
        async with self._ensure_lock:
            if spec.name in self._ensured_collections:
                return False
            has_existing = await self.has_collection(spec.name)
            is_created = False
            if not has_existing:
                await self._request_api(
                    "/v2/vectordb/collections/create",
                    build_create_collection_payload(spec),
                    is_write=True,
                    allow_already_exists=True,
                )
                is_created = True
                await self._create_indexes(spec)
            await self._ensure_collection_loaded(
                spec, should_ensure_indexes=has_existing
            )
            self._ensured_collections.add(spec.name)
            self._pk_fields[spec.name] = spec.primary_key_field
            return is_created

    async def drop_collection(self, collection_name: str) -> None:
        """幂等删除指定集合并清理本地元数据缓存。Args: collection_name。"""
        self._ensure_open()
        validate_milvus_ident(collection_name)
        try:
            await self._request_api(
                "/v2/vectordb/collections/drop",
                {"collectionName": collection_name},
                is_write=True,
            )
        except MilvusError as error:
            if not error.is_collection_not_found:
                raise
        finally:
            self._ensured_collections.discard(collection_name)
            self._pk_fields.pop(collection_name, None)

    async def upsert(
        self,
        collection_name: str,
        rows: Sequence[Mapping[str, object]],
        *,
        timeout_s: float | None = None,
    ) -> int:
        """按批次上限向目标集合幂等写入实体行并返回总写入条数。

        Args: collection_name, rows, timeout_s。
        """
        self._ensure_open()
        validate_milvus_ident(collection_name)
        if not rows:
            return 0
        total_upserted = 0
        for chunk in chunk_sequence(rows, _WRITE_BATCH_SIZE):
            data = await self._request_api(
                "/v2/vectordb/entities/upsert",
                {
                    "collectionName": collection_name,
                    "data": [dict(row) for row in chunk],
                },
                is_write=True,
                timeout_s=timeout_s,
            )
            total_upserted += extract_upsert_count(data, default=len(chunk))
        return total_upserted

    async def search(
        self,
        collection_name: str,
        *,
        vector: Sequence[float],
        anns_field: str,
        limit: int,
        options: MilvusSearchOptions | None = None,
    ) -> list[MilvusSearchHit]:
        """执行单向量近似近邻检索并返回排序后的命中列表。

        Args: collection_name, vector, anns_field, limit, options。
        """
        self._ensure_open()
        validate_milvus_ident(collection_name)
        validate_milvus_ident(anns_field)
        if limit <= 0:
            return []
        resolved = options or MilvusSearchOptions()
        payload = build_search_payload(
            collection_name,
            vector=vector,
            anns_field=anns_field,
            limit=limit,
            options=resolved,
            default_consistency=self._search_consistency_level,
        )
        data = await self._request_api(
            "/v2/vectordb/entities/search",
            payload,
            is_write=False,
            timeout_s=resolved.timeout_s,
        )
        primary_key_field = self._pk_fields.get(collection_name)
        if primary_key_field is None and needs_primary_key_resolution(data):
            primary_key_field = await self._resolve_primary_key_field(
                collection_name
            )
        return parse_search_hits(data, primary_key_field=primary_key_field)

    async def query(
        self,
        collection_name: str,
        *,
        filter_expr: str = "",
        output_fields: Sequence[str] = (),
        limit: int | None = None,
        offset: int | None = None,
        consistency_level: MilvusConsistencyLevel | None = None,
        timeout_s: float | None = None,
    ) -> list[dict[str, object]]:
        """执行标量过滤查询并返回字典列表。

        Args: collection_name, filter_expr, output_fields, limit, offset,
            consistency_level, timeout_s。
        """
        self._ensure_open()
        validate_milvus_ident(collection_name)
        payload = build_query_payload(
            collection_name,
            filter_expr=filter_expr,
            output_fields=tuple(output_fields),
            limit=limit,
            offset=offset,
            consistency_level=consistency_level,
        )
        data = await self._request_api(
            "/v2/vectordb/entities/query",
            payload,
            is_write=False,
            timeout_s=timeout_s,
        )
        return extract_row_dicts(data)

    async def count(
        self,
        collection_name: str,
        *,
        filter_expr: str = "",
        consistency_level: MilvusConsistencyLevel = "Strong",
        timeout_s: float | None = None,
    ) -> int:
        """统计集合中满足可选过滤条件的实体总数。

        Args: collection_name, filter_expr, consistency_level, timeout_s。
        """
        rows = await self.query(
            collection_name,
            filter_expr=filter_expr,
            output_fields=COUNT_OUTPUT_FIELDS,
            consistency_level=consistency_level,
            timeout_s=timeout_s,
        )
        if not rows:
            return 0
        return coerce_int(rows[0].get("count(*)"), default=0)

    async def get(
        self,
        collection_name: str,
        ids: Sequence[str],
        *,
        output_fields: Sequence[str] = (),
        consistency_level: MilvusConsistencyLevel | None = None,
        timeout_s: float | None = None,
    ) -> list[dict[str, object]]:
        """按主键序列分批读取实体记录并合并返回。

        Args: collection_name, ids, output_fields, consistency_level,
            timeout_s。
        """
        self._ensure_open()
        validate_milvus_ident(collection_name)
        if not ids:
            return []
        selected_fields = tuple(output_fields)
        effective_consistency = consistency_level or "Strong"
        collected: list[dict[str, object]] = []
        for chunk in chunk_sequence(ids, _WRITE_BATCH_SIZE):
            payload: dict[str, object] = {
                "collectionName": collection_name,
                "id": list(chunk),
                "consistencyLevel": effective_consistency,
            }
            if selected_fields:
                payload["outputFields"] = list(selected_fields)
            data = await self._request_api(
                "/v2/vectordb/entities/get",
                payload,
                is_write=False,
                timeout_s=timeout_s,
            )
            collected.extend(extract_row_dicts(data))
        return collected

    async def delete(
        self,
        collection_name: str,
        *,
        filter_expr: str = "",
        ids: Sequence[str] | None = None,
        timeout_s: float | None = None,
    ) -> int:
        """按过滤表达式或主键序列删除实体并返回删除计数。

        Args: collection_name, filter_expr, ids, timeout_s。
        """
        self._ensure_open()
        validate_milvus_ident(collection_name)
        id_items = tuple(ids) if ids is not None else ()
        if filter_expr and id_items:
            raise ValueError("delete 不能同时提供 filter_expr 与 ids")
        if not filter_expr and not id_items:
            return 0
        if id_items:
            primary_key = await self._resolve_primary_key_field(collection_name)
            total_deleted = 0
            for chunk in chunk_sequence(id_items, _WRITE_BATCH_SIZE):
                data = await self._request_api(
                    "/v2/vectordb/entities/delete",
                    {
                        "collectionName": collection_name,
                        "filter": milvus_in_filter(primary_key, chunk),
                    },
                    is_write=True,
                    timeout_s=timeout_s,
                )
                total_deleted += extract_delete_count(data, default=len(chunk))
            return total_deleted
        data = await self._request_api(
            "/v2/vectordb/entities/delete",
            {"collectionName": collection_name, "filter": filter_expr},
            is_write=True,
            timeout_s=timeout_s,
        )
        return extract_delete_count(data, default=0)

    def _ensure_open(self) -> None:
        """校验客户端尚未关闭，已关闭时立即抛出连接异常。"""
        if self._is_closed:
            raise MilvusError(
                "Milvus 客户端已关闭",
                kind=MilvusErrorKind.CONNECTION,
                is_retryable=False,
            )

    async def _resolve_primary_key_field(self, collection_name: str) -> str:
        """解析集合主键字段名，优先命中本地缓存。Args: collection_name。"""
        cached = self._pk_fields.get(collection_name)
        if cached is not None:
            return cached
        await self.describe_collection(collection_name)
        resolved = self._pk_fields.get(collection_name)
        if resolved is None:
            raise MilvusError(
                "无法识别 Milvus 集合主键字段",
                kind=MilvusErrorKind.DATA_ERROR,
                is_retryable=False,
            )
        return resolved

    async def _create_indexes(self, spec: MilvusCollectionSpec) -> None:
        """按集合规格一次性幂等创建全部向量与标量索引。Args: spec。"""
        if not spec.indexes:
            return
        await self._request_api(
            "/v2/vectordb/indexes/create",
            {
                "collectionName": spec.name,
                "indexParams": [
                    build_index_param(item) for item in spec.indexes
                ],
            },
            is_write=True,
            allow_already_exists=True,
        )

    async def _get_load_state(self, collection_name: str) -> str:
        """查询指定集合当前的内存加载状态字面量。Args: collection_name。"""
        data = await self._request_api(
            "/v2/vectordb/collections/get_load_state",
            {"collectionName": collection_name},
            is_write=False,
        )
        if not isinstance(data, Mapping):
            return ""
        return str(cast("Mapping[str, object]", data).get("loadState", ""))

    async def _ensure_collection_loaded(
        self, spec: MilvusCollectionSpec, *, should_ensure_indexes: bool
    ) -> None:
        """确保目标集合已加载至查询节点并轮询至就绪态。

        Args: spec, should_ensure_indexes。
        """
        if await self._get_load_state(spec.name) == _LOAD_STATE_LOADED:
            return
        if should_ensure_indexes:
            await self._create_indexes(spec)
        await self._request_api(
            "/v2/vectordb/collections/load",
            {"collectionName": spec.name},
            is_write=True,
        )
        loop = asyncio.get_running_loop()
        deadline_s = loop.time() + _LOAD_POLL_TIMEOUT_S
        while True:
            if await self._get_load_state(spec.name) == _LOAD_STATE_LOADED:
                return
            remaining_s = deadline_s - loop.time()
            if remaining_s <= 0:
                raise MilvusError(
                    "Milvus 集合加载等待超时",
                    kind=MilvusErrorKind.TIMEOUT,
                    is_retryable=False,
                )
            await asyncio.sleep(min(_LOAD_POLL_INTERVAL_S, remaining_s))

    def _invalidate_if_missing(
        self, body: Mapping[str, object], error: MilvusError
    ) -> None:
        """在收到集合不存在错误时清理对应的本地缓存条目。Args: body, error。"""
        if not error.is_collection_not_found:
            return
        collection_value = body.get("collectionName")
        if isinstance(collection_value, str):
            self._ensured_collections.discard(collection_value)
            self._pk_fields.pop(collection_value, None)

    async def _request_api(
        self,
        endpoint_path: str,
        payload: Mapping[str, object],
        *,
        is_write: bool,
        timeout_s: float | None = None,
        use_database: bool = True,
        allow_already_exists: bool = False,
    ) -> object:
        """发送 REST v2 请求并执行只读连接故障单次重试与集合缓存失效。

        Args: endpoint_path, payload, is_write, timeout_s, use_database,
            allow_already_exists。
        """
        self._ensure_open()
        effective_timeout_s = (
            self._default_timeout_s if timeout_s is None else timeout_s
        )
        url = f"{self._base_url}/{endpoint_path.lstrip('/')}"
        body: dict[str, object] = dict(payload)
        if use_database and self._database and "dbName" not in body:
            body["dbName"] = self._database
        headers = build_request_headers(self._token, effective_timeout_s)
        try:
            return await self._send_once(
                url=url,
                body=body,
                headers=headers,
                timeout_s=effective_timeout_s,
                is_write=is_write,
                allow_already_exists=allow_already_exists,
            )
        except MilvusError as error:
            self._invalidate_if_missing(body, error)
            if is_write or error.kind is not MilvusErrorKind.CONNECTION:
                raise
        try:
            return await self._send_once(
                url=url,
                body=body,
                headers=headers,
                timeout_s=effective_timeout_s,
                is_write=is_write,
                allow_already_exists=allow_already_exists,
            )
        except MilvusError as error:
            self._invalidate_if_missing(body, error)
            raise

    async def _send_once(
        self,
        *,
        url: str,
        body: Mapping[str, object],
        headers: Mapping[str, str],
        timeout_s: float,
        is_write: bool,
        allow_already_exists: bool,
    ) -> object:
        """执行单次 HTTP 调用并完成状态码与业务码归类解析。

        Args: url, body, headers, timeout_s, is_write, allow_already_exists。
        """
        try:
            status_code, raw_bytes = await self._transport.post(
                url,
                payload=body,
                headers=headers,
                timeout_s=timeout_s,
            )
        except MilvusError:
            raise
        except Exception as error:
            kind, is_retryable = classify_milvus_error(
                error=error, is_write=is_write
            )
            raise MilvusError(
                format_error_message(
                    kind=kind, vendor_code=None, http_status=None
                ),
                kind=kind,
                is_retryable=is_retryable,
            ) from error
        return unwrap_envelope(
            envelope=decode_json_object(raw_bytes),
            status_code=status_code,
            is_write=is_write,
            allow_already_exists=allow_already_exists,
        )
