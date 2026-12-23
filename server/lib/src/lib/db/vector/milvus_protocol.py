"""提供 Milvus 错误分类、DSN 解析、过滤转义纯函数及 Schema 与传输协议。"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Literal, Protocol
from urllib.parse import unquote, urlsplit

from lib.errors.base import DependencyUnavailable

_DEPENDENCY = "milvus"  # 下游依赖标识
_DEFAULT_PORT = 19530  # Milvus REST 默认端口号
_MAX_PORT = 65535  # TCP 端口号上限
_MAX_VECTOR_DIMENSIONS = 32768  # Milvus 浮点向量维度上限
_IDENT_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,254}$")  # 标识符正则

_HTTP_SCHEMES = frozenset({"milvus", "milvus+http", "http"})  # HTTP 协议集
_HTTPS_SCHEMES = frozenset({"milvus+https", "https"})  # HTTPS 协议集

_TIMEOUT_HTTP_STATUSES = frozenset({408, 504})  # 超时 HTTP 状态码
_TIMEOUT_VENDOR_CODES = frozenset({5, 1800})  # 超时厂商码集合
_TIMEOUT_MARKERS = ("timeout", "deadline exceeded")  # 超时文本标记

_AUTH_HTTP_STATUSES = frozenset({401, 403})  # 鉴权失败 HTTP 状态码
_AUTH_VENDOR_CODES = frozenset({1801, 1802, 2001})  # 鉴权失败厂商码
_AUTH_MARKERS = (  # 鉴权失败文本标记
    "unauthenticated",
    "permission denied",
    "invalid token",
    "authentication",
)

_COLLECTION_NOT_FOUND_CODE = 100  # 集合不存在厂商码
_COLLECTION_NOT_FOUND_MARKERS = (  # 集合不存在文本标记
    "collection not found",
    "can't find collection",
    "collection does not exist",
)

_DATABASE_NOT_FOUND_CODE = 800  # 数据库不存在厂商码
_DATABASE_NOT_FOUND_MARKERS = (  # 数据库不存在文本标记
    "database not found",
    "database does not exist",
)

_DATA_ERROR_HTTP_STATUSES = frozenset({400, 422})  # 数据错误 HTTP 状态码
_DATA_ERROR_VENDOR_CODES = frozenset({1100, 1101, 1102, 1103})  # 数据错误码
_DATA_ERROR_MARKERS = (  # 数据错误文本标记
    "invalid parameter",
    "dimension",
    "max_length",
    "parse expr",
    "schema",
    "data type",
)

_CONNECTION_HTTP_STATUSES = frozenset({502, 503})  # 连接故障 HTTP 状态码
_CONNECTION_TYPE_MARKERS = (  # 传输连接故障异常类型名标记
    "ConnectError",
    "NetworkError",
    "RemoteProtocolError",
    "TransportError",
)

MilvusConsistencyLevel = Literal["Strong", "Session", "Bounded", "Eventually"]
MilvusDataType = Literal["VarChar", "Int64", "Bool", "Double", "FloatVector"]
MilvusIndexType = Literal["HNSW", "FLAT", "IVF_FLAT", "AUTOINDEX", "INVERTED"]
MilvusMetricType = Literal["COSINE", "IP", "L2"]


class MilvusErrorKind(StrEnum):
    """表示 Milvus 客户端调用异常的归一化分类。"""

    CONNECTION = "connection"
    AUTH = "auth"
    DATABASE_NOT_FOUND = "database_not_found"
    COLLECTION_NOT_FOUND = "collection_not_found"
    DATA_ERROR = "data_error"
    TIMEOUT = "timeout"
    UNKNOWN = "unknown"


class MilvusError(DependencyUnavailable):
    """表示 Milvus 客户端操作失败并携带分类、状态码与可重试元数据。"""

    def __init__(
        self,
        message: str,
        *,
        kind: MilvusErrorKind,
        vendor_code: int | None = None,
        http_status: int | None = None,
        is_retryable: bool = False,
        context: dict[str, object] | None = None,
    ) -> None:
        """初始化 Milvus 异常实例及不含凭据的结构化诊断元数据。

        Args: message, kind, vendor_code, http_status, is_retryable, context。
        """
        merged: dict[str, object] = {
            "dependency": _DEPENDENCY,
            "error_kind": kind.value,
        }
        if vendor_code is not None:
            merged["vendor_code"] = vendor_code
        if http_status is not None:
            merged["upstream_http_status"] = http_status
        if context:
            merged.update(context)
        super().__init__(message, context=merged)
        self.kind = kind
        self.vendor_code = vendor_code
        self.upstream_http_status = http_status
        self.is_retryable = is_retryable

    @property
    def is_collection_not_found(self) -> bool:
        """判断当前错误是否表示目标集合不存在。"""
        return self.kind is MilvusErrorKind.COLLECTION_NOT_FOUND

    @property
    def is_database_not_found(self) -> bool:
        """判断当前错误是否表示目标数据库不存在。"""
        return self.kind is MilvusErrorKind.DATABASE_NOT_FOUND

    @property
    def is_data_error(self) -> bool:
        """判断当前错误是否属于不可重试的数据、参数或模式错误。"""
        return self.kind is MilvusErrorKind.DATA_ERROR

    @property
    def is_connection_error(self) -> bool:
        """判断当前错误是否属于传输连接故障或请求超时。"""
        return self.kind in (
            MilvusErrorKind.CONNECTION,
            MilvusErrorKind.TIMEOUT,
        )


def is_collection_not_found(error: BaseException) -> bool:
    """判断任意异常是否为 Milvus 集合不存在错误。Args: error。"""
    return isinstance(error, MilvusError) and error.is_collection_not_found


def is_database_not_found(error: BaseException) -> bool:
    """判断任意异常是否为 Milvus 数据库不存在错误。Args: error。"""
    return isinstance(error, MilvusError) and error.is_database_not_found


def is_data_error(error: BaseException) -> bool:
    """判断任意异常是否为 Milvus 数据或参数错误。Args: error。"""
    return isinstance(error, MilvusError) and error.is_data_error


def _contains_any(text: str, markers: tuple[str, ...]) -> bool:
    """判断文本是否命中任一特征子串。Args: text, markers。"""
    return any(marker in text for marker in markers)


def _is_timeout_signal(
    *,
    http_status: int | None,
    vendor_code: int | None,
    lowered: str,
    error: BaseException | None,
    type_name: str,
) -> bool:
    """判断错误信号是否属于调用超时类别。

    Args: http_status, vendor_code, lowered, error, type_name。
    """
    return (
        isinstance(error, TimeoutError)
        or "Timeout" in type_name
        or http_status in _TIMEOUT_HTTP_STATUSES
        or (
            vendor_code in _TIMEOUT_VENDOR_CODES
            and _contains_any(lowered, _TIMEOUT_MARKERS)
        )
    )


def _is_auth_signal(
    *,
    http_status: int | None,
    vendor_code: int | None,
    lowered: str,
) -> bool:
    """判断错误信号是否属于认证或鉴权拒绝类别。

    Args: http_status, vendor_code, lowered。
    """
    return (
        http_status in _AUTH_HTTP_STATUSES
        or vendor_code in _AUTH_VENDOR_CODES
        or _contains_any(lowered, _AUTH_MARKERS)
    )


def _is_data_error_signal(
    *,
    http_status: int | None,
    vendor_code: int | None,
    lowered: str,
    error: BaseException | None,
) -> bool:
    """判断错误信号是否属于参数、维度或模式错误类别。

    Args: http_status, vendor_code, lowered, error。
    """
    return (
        http_status in _DATA_ERROR_HTTP_STATUSES
        or vendor_code in _DATA_ERROR_VENDOR_CODES
        or isinstance(error, ValueError | TypeError)
        or _contains_any(lowered, _DATA_ERROR_MARKERS)
    )


def _is_connection_signal(
    *,
    http_status: int | None,
    error: BaseException | None,
    type_name: str,
) -> bool:
    """判断错误信号是否属于网络传输或网关不可达类别。

    Args: http_status, error, type_name。
    """
    return (
        isinstance(error, OSError)
        or _contains_any(type_name, _CONNECTION_TYPE_MARKERS)
        or http_status in _CONNECTION_HTTP_STATUSES
    )


def _classify_non_retryable_kind(
    *,
    http_status: int | None,
    vendor_code: int | None,
    lowered: str,
    error: BaseException | None,
) -> MilvusErrorKind | None:
    """判定不可重试的鉴权、资源缺失与数据错误类别。

    Args: http_status, vendor_code, lowered, error。
    """
    if _is_auth_signal(
        http_status=http_status, vendor_code=vendor_code, lowered=lowered
    ):
        return MilvusErrorKind.AUTH
    if vendor_code == _COLLECTION_NOT_FOUND_CODE or _contains_any(
        lowered, _COLLECTION_NOT_FOUND_MARKERS
    ):
        return MilvusErrorKind.COLLECTION_NOT_FOUND
    if vendor_code == _DATABASE_NOT_FOUND_CODE or _contains_any(
        lowered, _DATABASE_NOT_FOUND_MARKERS
    ):
        return MilvusErrorKind.DATABASE_NOT_FOUND
    if _is_data_error_signal(
        http_status=http_status,
        vendor_code=vendor_code,
        lowered=lowered,
        error=error,
    ):
        return MilvusErrorKind.DATA_ERROR
    return None


def classify_milvus_error(
    *,
    http_status: int | None = None,
    vendor_code: int | None = None,
    message: str = "",
    error: BaseException | None = None,
    is_write: bool = False,
) -> tuple[MilvusErrorKind, bool]:
    """将 HTTP 状态码、厂商码与异常按优先级归一化为错误类别与可重试标记。

    Args: http_status, vendor_code, message, error, is_write。
    """
    lowered = message.lower()
    type_name = type(error).__name__ if error is not None else ""
    if _is_timeout_signal(
        http_status=http_status,
        vendor_code=vendor_code,
        lowered=lowered,
        error=error,
        type_name=type_name,
    ):
        return MilvusErrorKind.TIMEOUT, not is_write
    non_retryable = _classify_non_retryable_kind(
        http_status=http_status,
        vendor_code=vendor_code,
        lowered=lowered,
        error=error,
    )
    if non_retryable is not None:
        return non_retryable, False
    if _is_connection_signal(
        http_status=http_status, error=error, type_name=type_name
    ):
        return MilvusErrorKind.CONNECTION, not is_write
    return MilvusErrorKind.UNKNOWN, False


@dataclass(frozen=True)
class ParsedMilvusDsn:
    """描述解析后的 Milvus REST 端点、库名与鉴权令牌。"""

    scheme: Literal["http", "https"]
    host: str
    port: int
    username: str
    password: str
    database: str
    base_url: str
    token: str


def validate_milvus_ident(name: str) -> str:
    """校验 Milvus 数据库、集合、字段或索引标识符白名单并返回原值。

    Args: name。
    """
    if _IDENT_PATTERN.fullmatch(name) is None:
        raise ValueError(f"非法的 Milvus 标识符：{name!r}")
    return name


def parse_milvus_dsn(dsn: str) -> ParsedMilvusDsn:
    """解析 Milvus 连接串为无凭据 REST 基础地址、库名与 Bearer 令牌。

    Args: dsn。
    """
    parts = urlsplit(dsn.strip())
    raw_scheme = parts.scheme.lower()
    if raw_scheme in _HTTP_SCHEMES:
        resolved_scheme: Literal["http", "https"] = "http"
    elif raw_scheme in _HTTPS_SCHEMES:
        resolved_scheme = "https"
    else:
        raise ValueError(f"不支持的 Milvus 连接串协议：{parts.scheme!r}")
    host = parts.hostname or ""
    if not host:
        raise ValueError("Milvus 连接串缺少主机名")
    try:
        parsed_port = parts.port
    except ValueError as error:
        raise ValueError("Milvus 连接串端口格式非法") from error
    port = _DEFAULT_PORT if parsed_port is None else parsed_port
    if port <= 0 or port > _MAX_PORT:
        raise ValueError(f"Milvus 连接串端口超出范围：{port}")
    username = unquote(parts.username) if parts.username is not None else ""
    password = unquote(parts.password) if parts.password is not None else ""
    raw_database = parts.path.lstrip("/")
    if "/" in raw_database:
        raise ValueError("Milvus 连接串数据库路径不允许包含多级斜杠")
    database = unquote(raw_database)
    if database:
        validate_milvus_ident(database)
    formatted_host = f"[{host}]" if ":" in host else host
    base_url = f"{resolved_scheme}://{formatted_host}:{port}"
    if username and password:
        token = f"{username}:{password}"
    elif password:
        token = password
    else:
        token = ""
    return ParsedMilvusDsn(
        scheme=resolved_scheme,
        host=host,
        port=port,
        username=username,
        password=password,
        database=database,
        base_url=base_url,
        token=token,
    )


def build_milvus_rest_url(dsn_or_base: str, endpoint_path: str) -> str:
    """根据连接串或基础地址拼接不含凭据的 Milvus REST 完整接口地址。

    Args: dsn_or_base, endpoint_path。
    """
    parsed = parse_milvus_dsn(dsn_or_base)
    return f"{parsed.base_url}/{endpoint_path.lstrip('/')}"


def quote_milvus_str(value: str) -> str:
    """校验并转义 Milvus 过滤表达式字符串字面量。Args: value。"""
    if "\x00" in value:
        raise ValueError("Milvus 字符串字面量不允许包含空字节")
    escaped = (
        value.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
    )
    return f'"{escaped}"'


def milvus_eq_filter(field: str, value: str | int | bool) -> str:
    """构造带标识符校验与安全转义的等值过滤表达式。Args: field, value。"""
    validate_milvus_ident(field)
    if isinstance(value, bool):
        return f"{field} == {'true' if value else 'false'}"
    if isinstance(value, int):
        return f"{field} == {value}"
    return f"{field} == {quote_milvus_str(value)}"


def milvus_in_filter(field: str, values: Sequence[str | int]) -> str:
    """构造带标识符校验与安全转义的集合包含过滤表达式。Args: field, values。"""
    validate_milvus_ident(field)
    if not values:
        raise ValueError("Milvus IN 过滤条件的值序列不能为空")
    formatted: list[str] = []
    for item in values:
        if isinstance(item, bool):
            raise TypeError("Milvus IN 过滤条件不支持布尔值")
        if isinstance(item, int):
            formatted.append(str(item))
        else:
            formatted.append(quote_milvus_str(item))
    return f"{field} in [{', '.join(formatted)}]"


@dataclass(frozen=True)
class MilvusFieldSpec:
    """描述 Milvus 集合的单个字段定义。"""

    name: str
    data_type: MilvusDataType
    is_primary: bool = False
    is_auto_id: bool = False
    max_length: int | None = None
    dim: int | None = None
    is_nullable: bool = False

    def __post_init__(self) -> None:
        """校验字段名、类型参数与主键组合约束。"""
        validate_milvus_ident(self.name)
        if self.data_type == "VarChar" and (
            self.max_length is None or self.max_length <= 0
        ):
            raise ValueError(
                f"VarChar 字段 {self.name} 必须指定正整数 max_length"
            )
        if self.data_type == "FloatVector":
            if (
                self.dim is None
                or self.dim < 1
                or self.dim > _MAX_VECTOR_DIMENSIONS
            ):
                raise ValueError(
                    f"FloatVector 字段 {self.name} 维度必须在 "
                    f"1..{_MAX_VECTOR_DIMENSIONS} 范围内"
                )
            if self.is_primary:
                raise ValueError(f"向量字段 {self.name} 不能作为主键")
        if self.is_primary and self.is_nullable:
            raise ValueError(f"主键字段 {self.name} 不允许可空")


@dataclass(frozen=True)
class MilvusIndexSpec:
    """描述 Milvus 向量字段或标量字段的索引定义。"""

    field_name: str
    index_name: str
    index_type: MilvusIndexType
    metric_type: MilvusMetricType | None = None
    params: tuple[tuple[str, int | float | str], ...] = ()

    def __post_init__(self) -> None:
        """校验索引标识符以及标量/向量索引与度量类型的匹配关系。"""
        validate_milvus_ident(self.field_name)
        validate_milvus_ident(self.index_name)
        if self.index_type == "INVERTED":
            if self.metric_type is not None:
                raise ValueError("INVERTED 标量索引不允许指定 metric_type")
        elif self.metric_type is None:
            raise ValueError(f"向量索引 {self.index_name} 必须指定 metric_type")


@dataclass(frozen=True)
class MilvusCollectionSpec:
    """描述 Milvus 集合的完整字段、索引与默认一致性规格。"""

    name: str
    fields: tuple[MilvusFieldSpec, ...]
    indexes: tuple[MilvusIndexSpec, ...]
    consistency_level: MilvusConsistencyLevel = "Bounded"
    is_dynamic_field_enabled: bool = False

    def __post_init__(self) -> None:
        """校验集合名、字段唯一性、唯一主键及索引目标字段存在性。"""
        validate_milvus_ident(self.name)
        if not self.fields:
            raise ValueError(f"集合 {self.name} 至少需要定义一个字段")
        field_names: set[str] = set()
        primary_count = 0
        for field_spec in self.fields:
            if field_spec.name in field_names:
                raise ValueError(
                    f"集合 {self.name} 存在重复字段：{field_spec.name}"
                )
            field_names.add(field_spec.name)
            if field_spec.is_primary:
                primary_count += 1
        if primary_count != 1:
            raise ValueError(f"集合 {self.name} 必须且只能定义一个主键字段")
        index_names: set[str] = set()
        for index_spec in self.indexes:
            if index_spec.field_name not in field_names:
                raise ValueError(
                    f"索引 {index_spec.index_name} 引用了未知字段："
                    f"{index_spec.field_name}"
                )
            if index_spec.index_name in index_names:
                raise ValueError(
                    f"集合 {self.name} 存在重复索引名：{index_spec.index_name}"
                )
            index_names.add(index_spec.index_name)

    @property
    def primary_key_field(self) -> str:
        """返回集合唯一主键字段的名称。"""
        return next(item.name for item in self.fields if item.is_primary)


@dataclass(frozen=True)
class MilvusSearchOptions:
    """封装 Milvus 向量检索的可选过滤、返回字段、度量与一致性参数。"""

    filter_expr: str = ""
    output_fields: tuple[str, ...] = ()
    metric_type: MilvusMetricType = "COSINE"
    search_params: Mapping[str, object] | None = None
    consistency_level: MilvusConsistencyLevel | None = None
    timeout_s: float | None = None


@dataclass(frozen=True)
class MilvusSearchHit:
    """表示单条 Milvus 向量近邻检索命中结果。"""

    id: str
    score: float
    fields: Mapping[str, object]


class MilvusHttpTransportProtocol(Protocol):
    """定义 Milvus REST v2 异步 HTTP 传输层抽象协议。"""

    async def post(
        self,
        url: str,
        *,
        payload: Mapping[str, object],
        headers: Mapping[str, str],
        timeout_s: float,
    ) -> tuple[int, bytes]:
        """向指定 REST 接口发送 JSON POST 请求并返回状态码与响应字节。

        Args: url, payload, headers, timeout_s。
        """
        ...

    async def aclose(self) -> None:
        """关闭传输层并释放全部底层连接资源。"""
        ...
