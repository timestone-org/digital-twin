"""报告 API 连接目录、在线连接管理、接口探测与模板中的非秘密取数配置。"""

import json
import re
import uuid
from typing import Annotated, Literal, Self, cast
from urllib.parse import unquote, urlsplit

from pydantic import (
    Field,
    JsonValue,
    SecretStr,
    field_validator,
    model_validator,
)

from collectwire.http import (
    MAX_JSON_DEPTH,
    MAX_REQUEST_FIELDS,
    validate_http_endpoint,
    validate_http_pointer,
)
from platform_server.apps.report.schemas.api_variable import (
    VARIABLE,
    is_known_variable,
)
from platform_server.apps.report.schemas.common import (
    Code,
    Granularity,
    InputModel,
    Label,
    OutputModel,
    Utc,
)

MAX_COLUMNS = 300  # 单个来源最大映射列数
MAX_HEADERS = 50  # 单个请求最大请求头数
MAX_CONFIG_BYTES = 65_536  # 请求配置最大字节数
MIN_HEADER_CHARACTER = 32  # 请求头值最小可见字符码
MAX_HEADER_CHARACTER = 126  # 请求头值最大可见字符码
_HEADER_NAME = re.compile(r"^[!#$%&'*+.^_`|~0-9a-zA-Z-]+$")  # 请求头名称正则
_FORBIDDEN_HEADERS = frozenset(  # 禁止覆盖的 HTTP 路由请求头
    {
        "host",
        "content-length",
        "transfer-encoding",
        "cookie",
        "set-cookie",
        "proxy-authorization",
        "connection",
    }
)
_REPORT_SENSITIVE_NAMES = frozenset(  # 禁止明文写入的敏感参数名
    {
        "authorization",
        "proxyauthorization",
        "cookie",
        "setcookie",
        "password",
        "passwd",
        "secret",
        "clientsecret",
        "accesstoken",
        "refreshtoken",
        "token",
        "apikey",
        "xapikey",
    }
)

type ReportApiAuthType = Literal[
    "none", "bearer", "api_key", "basic", "custom_headers"
]
type ReportApiConnectionOrigin = Literal["database", "env", "bdm"]
type TimeWindowMode = Literal["strict", "filter", "ignore"]


def _is_sensitive_param(name: str) -> bool:
    """判断参数名是否属于认证敏感字段。Args: name。"""
    normalized = re.sub(r"[^a-z0-9]", "", name.casefold())
    return normalized in _REPORT_SENSITIVE_NAMES or normalized.endswith(
        ("token", "password", "secret", "apikey")
    )


def _check_json_secrets(value: JsonValue, depth: int = 0) -> None:
    """校验 JSON 数据中不含敏感字段且未超深度上限。Args: value, depth。"""
    if depth > MAX_JSON_DEPTH:
        raise ValueError("API 请求体嵌套层数超过上限")
    if isinstance(value, dict):
        for key, item in value.items():
            if _is_sensitive_param(key):
                raise ValueError("HTTP 请求配置禁止保存认证秘密")
            _check_json_secrets(item, depth + 1)
    elif isinstance(value, list):
        for item in value:
            _check_json_secrets(item, depth + 1)


def _pointer(value: str) -> str:
    """校验 JSON Pointer 取值格式。Args: value。"""
    validate_http_pointer(value or "$")
    if value == "$":
        raise ValueError("JSON Pointer 根值请使用空字符串")
    return value


def _validate_variables(value: JsonValue) -> None:
    """校验参数中的报告期占位变量是否合法。Args: value。"""
    if isinstance(value, str):
        plain = VARIABLE.sub(
            lambda found: (
                "" if is_known_variable(found.group(1)) else found.group()
            ),
            value,
        )
        if "{{" in plain or "}}" in plain:
            raise ValueError("API 参数包含不支持的报告期变量")
    elif isinstance(value, dict):
        for child in value.values():
            _validate_variables(child)
    elif isinstance(value, list):
        for child in value:
            _validate_variables(child)


def _validate_base_url(value: str) -> str:
    """校验并规范化外部接口基础地址。Args: value。"""
    validate_http_endpoint(value)
    parsed = urlsplit(value)
    if parsed.query or "\\" in value:
        raise ValueError("API 连接地址不能包含查询参数或反斜杠")
    return value.rstrip("/")


def _validate_header_map(
    headers: dict[str, str], *, should_reject_secrets: bool = False
) -> dict[str, str]:
    """校验请求头集合的合法性与数量限制。

    Args:
        headers, should_reject_secrets。
    """
    if len(headers) > MAX_HEADERS:
        raise ValueError("API 请求头超过数量上限")
    if len({name.casefold() for name in headers}) != len(headers):
        raise ValueError("API 请求头不能重复")
    for name, value in headers.items():
        if (
            not _HEADER_NAME.fullmatch(name)
            or name.casefold() in _FORBIDDEN_HEADERS
        ):
            raise ValueError("API 请求头名称不合法或覆盖网络路由")
        if should_reject_secrets and _is_sensitive_param(name):
            raise ValueError(
                "认证请求头请通过凭据字段配置，勿明文写入普通请求头"
            )
        if any(
            not MIN_HEADER_CHARACTER <= ord(char) <= MAX_HEADER_CHARACTER
            for char in value
        ):
            raise ValueError("API 请求头值不合法")
    return headers


def _validate_path(path: str) -> str:
    """校验相对接口路径不含非法跳转或查询参数。Args: path。"""
    decoded = unquote(path)
    if (
        not decoded.startswith("/")
        or decoded.startswith("//")
        or any(char in decoded for char in ("\\", "?", "#", "%"))
        or any(ord(char) <= MIN_HEADER_CHARACTER for char in decoded)
        or any(part in {".", ".."} for part in decoded.split("/"))
        or urlsplit(decoded).netloc
    ):
        raise ValueError("API 路径须为不含跳转、查询参数和片段的相对路径")
    _validate_variables(path)
    return path


def _validate_query_and_body(
    method: Literal["GET", "POST"],
    query: dict[str, str],
    body: dict[str, JsonValue] | None,
) -> None:
    """校验查询参数与请求体的安全及大小限制。Args: method, query, body。"""
    if len(query) > MAX_REQUEST_FIELDS:
        raise ValueError("API 查询参数超过数量上限")
    if method == "GET" and body is not None:
        raise ValueError("GET 请求不能携带请求体")
    for key, value in query.items():
        if _is_sensitive_param(key):
            raise ValueError("HTTP 查询参数禁止保存认证秘密")
        _validate_variables(value)
    if body is not None:
        _check_json_secrets(body)
        _validate_variables(body)
    payload_size = len(
        json.dumps(
            {"method": method, "query": query, "body": body},
            ensure_ascii=False,
        ).encode("utf-8")
    )
    if payload_size > MAX_CONFIG_BYTES:
        raise ValueError("API 请求配置超过大小上限")


class ReportApiColumn(InputModel):
    """把响应字段映射为报告可用列。"""

    key: Code
    name: Label
    pointer: str = Field(max_length=1024)
    data_type: Literal["number", "text", "boolean"] = "number"

    @field_validator("pointer")
    @classmethod
    def validate_pointer(cls, value: str) -> str:
        """校验列映射指针。Args: value。"""
        return _pointer(value)


class ReportApiConnection(InputModel):
    """运行时已授权连接与请求头（来自部署设置或数据库解密结果）。"""

    code: Code
    name: Label
    base_url: str = Field(max_length=2048)
    headers: dict[str, SecretStr] = Field(default_factory=dict)

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str) -> str:
        """校验连接基础地址。Args: value。"""
        return _validate_base_url(value)

    @field_validator("headers")
    @classmethod
    def validate_headers(
        cls, headers: dict[str, SecretStr]
    ) -> dict[str, SecretStr]:
        """校验连接请求头集合。Args: headers。"""
        _validate_header_map(
            {name: item.get_secret_value() for name, item in headers.items()},
            should_reject_secrets=False,
        )
        return headers


class ReportApiConnectionCreateIn(InputModel):
    """在线新建第三方 HTTP/HTTPS 连接。"""

    code: Annotated[Code, Field(max_length=60)]
    name: Label
    description: str | None = Field(default=None, max_length=500)
    base_url: str = Field(max_length=2048)
    auth_type: ReportApiAuthType = "none"
    auth_header_name: str | None = Field(default=None, max_length=128)
    username: str | None = Field(default=None, max_length=128)
    credential: SecretStr | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    is_enabled: bool = True

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str) -> str:
        """校验连接基础地址。Args: value。"""
        return _validate_base_url(value)

    @field_validator("headers")
    @classmethod
    def validate_headers(cls, headers: dict[str, str]) -> dict[str, str]:
        """校验非秘密请求头集合。Args: headers。"""
        return _validate_header_map(headers, should_reject_secrets=True)

    @model_validator(mode="after")
    def validate_auth(self) -> Self:
        """校验新建连接的认证参数组合。"""
        _check_connection_auth(
            auth_type=self.auth_type,
            auth_header_name=self.auth_header_name,
            username=self.username,
            credential=self.credential,
            is_update=False,
        )
        return self


class ReportApiConnectionUpdateIn(InputModel):
    """在线更新第三方 HTTP/HTTPS 连接，未传凭据时保留原凭据。"""

    expected_version: int = Field(ge=1)
    name: Label | None = None
    description: str | None = Field(default=None, max_length=500)
    base_url: str | None = Field(default=None, max_length=2048)
    auth_type: ReportApiAuthType | None = None
    auth_header_name: str | None = Field(default=None, max_length=128)
    username: str | None = Field(default=None, max_length=128)
    credential: SecretStr | None = None
    should_clear_credential: bool = False
    headers: dict[str, str] | None = None
    is_enabled: bool | None = None

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str | None) -> str | None:
        """校验更新的基础地址。Args: value。"""
        return _validate_base_url(value) if value is not None else None

    @field_validator("headers")
    @classmethod
    def validate_headers(
        cls, headers: dict[str, str] | None
    ) -> dict[str, str] | None:
        """校验更新的非秘密请求头集合。Args: headers。"""
        if headers is None:
            return None
        return _validate_header_map(headers, should_reject_secrets=True)


def _check_connection_auth(
    *,
    auth_type: ReportApiAuthType,
    auth_header_name: str | None,
    username: str | None,
    credential: SecretStr | None,
    is_update: bool,
) -> None:
    """校验连接认证配置完整性。

    Args:
        auth_type, auth_header_name, username, credential, is_update。
    """
    secret = credential.get_secret_value() if credential is not None else ""
    if auth_type == "api_key":
        header_name = (auth_header_name or "X-API-Key").strip()
        if (
            not _HEADER_NAME.fullmatch(header_name)
            or header_name.casefold() in _FORBIDDEN_HEADERS
        ):
            raise ValueError("API Key 请求头名称不合法")
    if auth_type == "basic" and not (username or "").strip():
        raise ValueError("Basic 认证必须填写用户名")
    if auth_type == "custom_headers" and secret:
        _parse_secret_headers(secret)
    if not is_update and auth_type != "none" and not secret:
        raise ValueError("所选认证方式必须提供凭据")


def _parse_secret_headers(raw: str) -> dict[str, str]:
    """解析并校验自定义认证请求头文本。Args: raw。"""
    try:
        parsed: object = json.loads(raw)
    except ValueError as error:
        raise ValueError("自定义认证请求头必须是合法 JSON 对象") from error
    if not isinstance(parsed, dict):
        raise ValueError("自定义认证请求头必须是键值均为字符串的 JSON 对象")
    result: dict[str, str] = {}
    for key, value in cast(dict[object, object], parsed).items():
        if not isinstance(key, str) or not isinstance(value, str):
            raise ValueError("自定义认证请求头必须是键值均为字符串的 JSON 对象")
        result[key] = value
    return _validate_header_map(result, should_reject_secrets=False)


class ReportApiConnectionItemOut(OutputModel):
    """第三方 HTTP 连接列表与详情响应，绝不暴露凭据与部署级私密地址。"""

    id: uuid.UUID | None = None
    code: str
    name: str
    description: str | None = None
    base_url: str | None = None
    auth_type: ReportApiAuthType = "none"
    auth_header_name: str | None = None
    username: str | None = None
    has_credential: bool = False
    headers: dict[str, str] = Field(default_factory=dict[str, str])
    is_enabled: bool = True
    origin: ReportApiConnectionOrigin = "database"
    row_version: int = 1
    created_at: Utc | None = None
    updated_at: Utc | None = None


class ReportApiSource(InputModel):
    """模板持久化的 API 读取定义，不含凭据。"""

    code: Annotated[Code, Field(max_length=60)]
    name: Label
    connection: Code
    path: str = Field(min_length=1, max_length=2048)
    method: Literal["GET", "POST"] = "GET"
    query: dict[str, str] = Field(default_factory=dict)
    body: dict[str, JsonValue] | None = None
    rows_pointer: str = Field(default="", max_length=1024)
    row_shape: Literal["auto", "single"] = "auto"
    time_pointer: str | None = Field(default=None, max_length=1024)
    time_window_mode: TimeWindowMode = "strict"
    allow_missing_fields: bool = False
    columns: list[ReportApiColumn] = Field(min_length=1, max_length=MAX_COLUMNS)
    offset: int = Field(default=0, ge=-120, le=120)

    @field_validator("path")
    @classmethod
    def validate_path(cls, path: str) -> str:
        """校验接口相对路径。Args: path。"""
        return _validate_path(path)

    @field_validator("rows_pointer", "time_pointer")
    @classmethod
    def validate_mapping(cls, value: str | None) -> str | None:
        """校验行或时间字段映射指针。Args: value。"""
        return _pointer(value) if value is not None else None

    @model_validator(mode="after")
    def validate_request(self) -> Self:
        """校验映射列唯一性与请求参数约束。"""
        if len({column.key for column in self.columns}) != len(self.columns):
            raise ValueError("API 映射列编码不能重复")
        _validate_query_and_body(self.method, self.query, self.body)
        return self


class ReportApiProbeIn(InputModel):
    """配置期一键测试第三方 HTTP/HTTPS 接口并自动嗅探字段映射。"""

    connection: Code
    path: str = Field(min_length=1, max_length=2048)
    method: Literal["GET", "POST"] = "GET"
    query: dict[str, str] = Field(default_factory=dict)
    body: dict[str, JsonValue] | None = None
    rows_pointer: str = Field(default="", max_length=1024)
    row_shape: Literal["auto", "single"] = "auto"
    period: str = Field(min_length=1, max_length=16)
    granularity: Granularity = "month"
    offset: int = Field(default=0, ge=-120, le=120)

    @field_validator("path")
    @classmethod
    def validate_path(cls, path: str) -> str:
        """校验探测接口相对路径。Args: path。"""
        return _validate_path(path)

    @field_validator("rows_pointer")
    @classmethod
    def validate_rows_pointer(cls, value: str) -> str:
        """校验探测数据行指针。Args: value。"""
        return _pointer(value)

    @model_validator(mode="after")
    def validate_request(self) -> Self:
        """校验探测请求参数约束。"""
        _validate_query_and_body(self.method, self.query, self.body)
        return self


class ReportApiProbeColumnOut(OutputModel):
    """自动嗅探得到的候选字段映射。"""

    key: str
    name: str
    pointer: str
    data_type: Literal["number", "text", "boolean"]
    sample: str = ""


class ReportApiProbeOut(OutputModel):
    """接口探测结果：脱敏样例与候选字段清单，不回传凭据或上游原始地址。"""

    http_status: int
    duration_ms: int
    detected_rows_pointer: str
    detected_row_shape: Literal["auto", "single"]
    row_count: int
    suggested_time_pointer: str | None = None
    suggested_columns: list[ReportApiProbeColumnOut] = Field(
        default_factory=list[ReportApiProbeColumnOut]
    )
    sample_rows: list[dict[str, str]] = Field(
        default_factory=list[dict[str, str]]
    )
    sample_json_preview: str = ""
