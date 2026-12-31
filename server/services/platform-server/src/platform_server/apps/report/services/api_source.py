"""报告期 API 响应解析与生效值快照转换。"""

import json
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Literal, cast, overload
from urllib.parse import quote
from zoneinfo import ZoneInfo

import httpx
from pydantic import JsonValue

from lib.errors import AppError
from lib.utils.timeutils import format_rfc3339
from platform_server.apps.dataset.services import ColumnSpec, EffectiveRow
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.api_source import (
    ReportApiColumn,
    ReportApiConnection,
    ReportApiSource,
    TimeWindowMode,
)
from platform_server.apps.report.schemas.api_variable import (
    VARIABLE,
    format_date_variable,
    parse_date_variable,
)
from platform_server.apps.report.schemas.common import Granularity
from platform_server.apps.report.services.api_request import (
    ApiRequest,
    ApiRequestSpec,
    fetch_requests,
    fetch_requests_partial,
)
from platform_server.apps.report.services.period import (
    WindowOptions,
    format_period,
    resolve_window,
)
from platform_server.apps.report.services.source import SourceData

type ApiJson = str | bool | int | Decimal | list[ApiJson] | dict[
    str, ApiJson
] | None
MAX_ROWS = 1000  # 单次响应允许的最大记录数
MAX_JSON_DEPTH = 64  # JSON 响应最大嵌套深度
MAX_NUMBER_CHARACTERS = 128  # 数字文本最大字符数
MAX_NUMBER_DIGITS = 100  # 数字有效位数上限
MAX_NUMBER_EXPONENT = 100  # 数字指数绝对值上限
MAX_TEXT_CHARACTERS = 10_000  # 文本字段最大字符数
MAX_MAPPED_BYTES = 2_000_000  # 映射结果最大字节数
_STAMP_STRICT = re.compile(  # 严格 RFC3339 时间格式
    r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})"
)
_STAMP_TZ_RELAXED = re.compile(  # 宽松带时区时间格式
    r"\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}"
    r"(?:\.\d+)?(?:[Zz]|[+-]\d{2}:?\d{2})"
)
_MILLIS_THRESHOLD = 1e11  # 毫秒时间戳判定阈值
_LOCAL_FORMATS = (  # 支持的本地时间解析格式
    "%Y-%m-%dT%H:%M:%S.%f",
    "%Y-%m-%dT%H:%M:%S",
    "%Y-%m-%d %H:%M:%S.%f",
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%d %H:%M",
    "%Y-%m-%d",
    "%Y/%m/%d %H:%M:%S",
    "%Y/%m/%d",
    "%Y-%m",
)
_ARRAY_INDEX = re.compile(r"0|[1-9]\d*")  # JSON Pointer 数组索引匹配
MISSING_FIELD = object()  # 字段缺失哨兵对象
_DEFAULT_MISSING_MESSAGE = (  # 默认字段缺失错误文案
    "API 响应缺少已配置的字段，请检查字段映射"
)


@overload
def resolve_pointer(
    document: ApiJson,
    pointer: str,
    *,
    allow_missing: Literal[False] = False,
    missing_message: str = ...,
    index_error_message: str | None = ...,
) -> ApiJson: ...


@overload
def resolve_pointer(
    document: ApiJson,
    pointer: str,
    *,
    allow_missing: bool,
    missing_message: str = ...,
    index_error_message: str | None = ...,
) -> ApiJson | object: ...


def resolve_pointer(
    document: ApiJson,
    pointer: str,
    *,
    allow_missing: bool = False,
    missing_message: str = _DEFAULT_MISSING_MESSAGE,
    index_error_message: str | None = None,
) -> ApiJson | object:
    """按 JSON Pointer 读取文档字段值，缺失时按配置抛错或返回哨兵。

    Args: document, pointer, allow_missing, missing_message,
        index_error_message。
    """
    value: ApiJson = document
    for raw in pointer.split("/")[1:] if pointer else ():
        key = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(value, dict) and key in value:
            value = value[key]
        elif isinstance(value, list) and _ARRAY_INDEX.fullmatch(key):
            index = int(key)
            if index >= len(value):
                if allow_missing:
                    return MISSING_FIELD
                raise ReportInvalid(index_error_message or missing_message)
            value = value[index]
        else:
            if allow_missing:
                return MISSING_FIELD
            raise ReportInvalid(missing_message)
    return value


def _parse(payload: bytes | str) -> ApiJson:
    """将 JSON 文本或字节解析为文档对象。Args: payload。"""
    return json.loads(payload, parse_float=Decimal, parse_constant=Decimal)


def _unwrapped(document: ApiJson) -> ApiJson:
    """解开被二次序列化的 JSON 字符串。Args: document。"""
    if not isinstance(document, str) or document.lstrip()[:1] not in ("[", "{"):
        return document
    try:
        return _parse(document)
    except ValueError:
        return document


def parse_api_json(payload: bytes) -> ApiJson:
    """解析并校验有界深度的 JSON 响应。Args: payload。"""
    try:
        document = _unwrapped(_parse(payload))
    except (ValueError, RecursionError, InvalidOperation):
        raise ReportInvalid("API 响应不是合法 JSON") from None
    pending: list[tuple[ApiJson, int]] = [(document, 0)]
    while pending:
        value, depth = pending.pop()
        if depth > MAX_JSON_DEPTH:
            raise ReportInvalid("API 响应 JSON 超过深度上限")
        if isinstance(value, Decimal) and not value.is_finite():
            raise ReportInvalid("API 响应包含非有限数值")
        if isinstance(value, dict):
            pending.extend((child, depth + 1) for child in value.values())
        elif isinstance(value, list):
            pending.extend((child, depth + 1) for child in value)
    return document


def _number(value: object, *, is_tolerant: bool = False) -> Decimal | None:
    """校验并转换为有界十进制数。Args: value, is_tolerant。"""
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise ReportInvalid("API 数字字段类型不匹配")
    cleaned: str | int | Decimal = value
    if isinstance(value, str):
        if len(value) > MAX_NUMBER_CHARACTERS:
            raise ReportInvalid("API 数字字段超过精度或范围上限")
        text = value.strip()
        if is_tolerant and not text:
            return None
        if is_tolerant and "," in text:
            text = text.replace(",", "")
        cleaned = text
    try:
        number = Decimal(cleaned)
    except InvalidOperation:
        raise ReportInvalid("API 数字字段不是有效数值") from None
    if not number.is_finite():
        raise ReportInvalid("API 数字字段必须是有限数值")
    if (
        len(number.as_tuple().digits) > MAX_NUMBER_DIGITS
        or abs(number.adjusted()) > MAX_NUMBER_EXPONENT
    ):
        raise ReportInvalid("API 数字字段超过精度或范围上限")
    return number


def _boolean(value: object, *, is_tolerant: bool = False) -> bool:
    """校验并转换为布尔值。Args: value, is_tolerant。"""
    if isinstance(value, bool):
        return value
    if is_tolerant:
        if isinstance(value, (int, Decimal)) and value in (0, 1):
            return bool(value)
        if isinstance(value, str):
            lowered = value.strip().casefold()
            if lowered in ("true", "1", "yes"):
                return True
            if lowered in ("false", "0", "no"):
                return False
    raise ReportInvalid("API 布尔字段类型不匹配")


def _column_value(
    row: ApiJson, column: ReportApiColumn, *, is_tolerant: bool
) -> object:
    """提取并校验单列取值。Args: row, column, is_tolerant。"""
    value = resolve_pointer(row, column.pointer, allow_missing=is_tolerant)
    if value is MISSING_FIELD or value is None:
        return None
    if column.data_type == "number":
        return _number(value, is_tolerant=is_tolerant)
    if column.data_type == "boolean":
        try:
            return _boolean(value, is_tolerant=is_tolerant)
        except ReportInvalid:
            raise ReportInvalid(
                f"API 字段「{column.name}」类型不匹配"
            ) from None
    if isinstance(value, str):
        text = value
    elif is_tolerant and isinstance(value, (int, Decimal, bool)):
        text = (
            ("true" if value else "false")
            if isinstance(value, bool)
            else (
                format(value, "f") if isinstance(value, Decimal) else str(value)
            )
        )
    else:
        raise ReportInvalid(f"API 字段「{column.name}」类型不匹配")
    if len(text) > MAX_TEXT_CHARACTERS:
        raise ReportInvalid("API 文本字段超过 10000 字符上限")
    return text


@dataclass
class _MappingBudget:
    """映射结果总字节预算计数器。"""

    size_bytes: int = 0

    def include(self, key: str, value: object) -> None:
        """累计单个字段体积并校验上限。Args: key, value。"""
        encoded_value = (
            format(value, "f") if isinstance(value, Decimal) else value
        )
        try:
            self.size_bytes += len(
                json.dumps({key: encoded_value}, ensure_ascii=False).encode(
                    "utf-8"
                )
            )
        except UnicodeError:
            raise ReportInvalid("API 文本字段包含无效 Unicode 字符") from None
        if self.size_bytes > MAX_MAPPED_BYTES:
            raise ReportInvalid(
                "API 映射数据超过 2 MB 上限，请减少字段或查询范围"
            )


def _mapped_values(
    row: ApiJson, source: ReportApiSource, budget: _MappingBudget
) -> dict[str, object]:
    """将单行记录映射为键值字典。Args: row, source, budget。"""
    values: dict[str, object] = {}
    is_tolerant = source.allow_missing_fields
    for column in source.columns:
        value = _column_value(row, column, is_tolerant=is_tolerant)
        budget.include(column.key, value)
        values[column.key] = value
    return values


def _parse_unix_stamp(raw: int | Decimal) -> datetime:
    """将秒或毫秒时间戳转为 UTC 时间。Args: raw。"""
    numeric = float(raw)
    if numeric > _MILLIS_THRESHOLD:
        numeric /= 1000.0
    try:
        return datetime.fromtimestamp(numeric, tz=UTC)
    except (ValueError, OSError, OverflowError):
        raise ReportInvalid("API 时间字段不是有效时间") from None


def _parse_flexible_stamp(raw: object, zone: ZoneInfo) -> datetime:
    """按兼容格式解析时间值为 UTC 时间。Args: raw, zone。"""
    if isinstance(raw, (int, Decimal)) and not isinstance(raw, bool):
        return _parse_unix_stamp(raw)
    if not isinstance(raw, str):
        raise ReportInvalid("API 时间字段不是有效时间")
    text = raw.strip()
    if re.fullmatch(r"\d{10}(?:\d{3})?", text):
        return _parse_unix_stamp(int(text))
    if _STAMP_TZ_RELAXED.fullmatch(text):
        normalized = text.replace("z", "+00:00").replace("Z", "+00:00")
        try:
            return datetime.fromisoformat(normalized).astimezone(UTC)
        except ValueError:
            raise ReportInvalid("API 时间字段不是有效时间") from None
    for fmt in _LOCAL_FORMATS:
        try:
            parsed = datetime.strptime(text, fmt).replace(tzinfo=zone)
            return parsed.astimezone(UTC)
        except ValueError:
            continue
    raise ReportInvalid("API 时间字段不是有效时间")


def _stamp(
    row: ApiJson,
    pointer: str | None,
    fallback: datetime,
    *,
    mode: TimeWindowMode,
    zone: ZoneInfo,
    allow_missing: bool,
) -> datetime:
    """解析记录时间戳并处理缺失。

    Args: row, pointer, fallback, mode, zone, allow_missing。
    """
    if pointer is None:
        return fallback
    raw = resolve_pointer(row, pointer, allow_missing=allow_missing)
    if (
        raw is MISSING_FIELD
        or raw is None
        or (isinstance(raw, str) and not raw.strip())
    ):
        if mode != "strict" or allow_missing:
            return fallback
        raise ReportInvalid("API 时间字段须为带时区的 RFC3339 时间")
    if mode != "strict":
        return _parse_flexible_stamp(raw, zone)
    if not isinstance(raw, str) or not _STAMP_STRICT.fullmatch(raw):
        raise ReportInvalid("API 时间字段须为带时区的 RFC3339 时间")
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone(
            UTC
        )
    except ValueError:
        raise ReportInvalid("API 时间字段不是有效时间") from None


def _mapped(
    payload: bytes,
    source: ReportApiSource,
    since: datetime,
    until: datetime,
    zone: ZoneInfo,
) -> SourceData:
    """将响应体映射为时间有序的数据快照。

    Args: payload, source, since, until, zone。
    """
    selected = resolve_pointer(parse_api_json(payload), source.rows_pointer)
    if isinstance(selected, list) and source.row_shape == "auto":
        rows = cast(list[ApiJson], selected)
    elif isinstance(selected, (dict, list)):
        rows = [cast(ApiJson, selected)]
    else:
        raise ReportInvalid("API 记录路径必须指向对象或数组")
    if len(rows) > MAX_ROWS:
        raise ReportInvalid("API 响应超过 1000 行，请缩小查询范围")
    budget = _MappingBudget()
    built = [
        EffectiveRow(
            ts=_stamp(
                row,
                source.time_pointer,
                since,
                mode=source.time_window_mode,
                zone=zone,
                allow_missing=source.allow_missing_fields,
            ),
            source=f"api:{source.code}",
            values=_mapped_values(row, source, budget),
        )
        for row in rows
    ]
    if source.time_window_mode == "strict":
        if any(not since <= row.ts < until for row in built):
            raise ReportInvalid(
                "API 返回时间超出所选报告期，请检查时间参数映射"
            )
    elif source.time_window_mode == "filter":
        built = [row for row in built if since <= row.ts < until]
    return SourceData(
        rows=tuple(sorted(built, key=lambda row: row.ts)),
        columns=tuple(
            ColumnSpec(
                key=column.key,
                name=column.name,
                data_type=column.data_type,
                unit="",
            )
            for column in source.columns
        ),
        is_truncated=False,
    )


@dataclass(frozen=True)
class _Variables:
    """单次请求的报告期变量上下文。"""

    values: dict[str, str]
    base: date

    def resolve(self, token: str) -> str:
        """解析报告期变量占位符。Args: token。"""
        if token in self.values:
            return self.values[token]
        variable = parse_date_variable(token)
        if variable is None:
            raise ReportInvalid("API 参数包含不支持的报告期变量")
        try:
            return format_date_variable(variable, self.base)
        except (ValueError, OverflowError):
            raise ReportInvalid("API 日期变量超出可计算范围") from None


def _expand(
    value: str,
    variables: _Variables,
    escape: Callable[[str], str] = str,
) -> str:
    """展开字符串中的报告期变量。Args: value, variables, escape。"""
    expanded = VARIABLE.sub(
        lambda found: escape(variables.resolve(found.group(1))), value
    )
    if "{{" in expanded or "}}" in expanded:
        raise ReportInvalid("API 参数包含不支持的报告期变量")
    return expanded


def _expand_body(value: JsonValue, variables: _Variables) -> JsonValue:
    """递归展开请求体中的报告期变量。Args: value, variables。"""
    if isinstance(value, str):
        return _expand(value, variables)
    if isinstance(value, dict):
        return {
            key: _expand_body(child, variables) for key, child in value.items()
        }
    if isinstance(value, list):
        return [_expand_body(child, variables) for child in value]
    return value


def _escape_path(value: str) -> str:
    """对路径变量值进行 URL 转义。Args: value。"""
    return quote(value, safe="")


def build_api_request(
    source: ApiRequestSpec,
    connection: ReportApiConnection,
    period: str,
    granularity: Granularity,
    timezone: str,
) -> tuple[ApiRequest, datetime, datetime]:
    """展开报告期变量并构造单次 API 请求。

    Args: source, connection, period, granularity, timezone。
    """
    zone = ZoneInfo(timezone)
    try:
        since, until = resolve_window(
            period,
            granularity,
            zone,
            WindowOptions(offset=source.offset),
        )
    except ValueError:
        raise ReportInvalid(
            "API 报告期格式与模板周期不匹配，请检查报告期"
        ) from None
    local_start = since.astimezone(zone)
    local_end_day = (until.astimezone(zone) - timedelta(days=1)).date()
    variables = _Variables(
        values={
            "period": format_period(local_start, granularity),
            "start": format_rfc3339(since),
            "end": format_rfc3339(until),
            "start_date": local_start.date().isoformat(),
            "end_date": local_end_day.isoformat(),
            "timezone": timezone,
        },
        base=local_start.date(),
    )
    body = source.body
    return (
        ApiRequest(
            source=source,
            connection=connection,
            path=_expand(source.path, variables, _escape_path),
            query={
                key: _expand(value, variables)
                for key, value in source.query.items()
            },
            body=(
                {
                    key: _expand_body(value, variables)
                    for key, value in body.items()
                }
                if body is not None
                else None
            ),
        ),
        since,
        until,
    )


class ApiSourceReader:
    """支持注入传输层的 API 数据读取器。"""

    def __init__(
        self,
        connections: Sequence[ReportApiConnection],
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        """初始化连接配置与传输层。Args: connections, transport。"""
        self._connections = {
            connection.code: connection for connection in connections
        }
        self._transport = transport

    async def fetch(
        self,
        sources: Sequence[ReportApiSource],
        period: str,
        granularity: Granularity,
        timezone: str,
    ) -> dict[str, SourceData]:
        """按定义一次取数并投影所有列。

        Args: sources, period, granularity, timezone。
        """
        if not sources:
            return {}
        zone = ZoneInfo(timezone)
        wanted: list[tuple[ReportApiSource, ApiRequest, datetime, datetime]] = (
            []
        )
        for source in sources:
            connection = self._connections.get(source.connection)
            if connection is None:
                raise ReportInvalid(
                    f"API 连接「{source.connection}」未配置，请联系管理员"
                )
            request, since, until = build_api_request(
                source, connection, period, granularity, timezone
            )
            wanted.append((source, request, since, until))
        payloads = await fetch_requests(
            [item[1] for item in wanted], self._transport
        )
        found: dict[str, SourceData] = {}
        for (source, _request, since, until), payload in zip(
            wanted, payloads, strict=True
        ):
            try:
                found[f"api:{source.code}"] = _mapped(
                    payload, source, since, until, zone
                )
            except ReportInvalid as error:
                raise ReportInvalid(
                    f"数据来源「{source.name}」：{error.message}"
                ) from None
        return found

    async def fetch_partial(
        self,
        sources: Sequence[ReportApiSource],
        period: str,
        granularity: Granularity,
        timezone: str,
    ) -> tuple[dict[str, SourceData], dict[str, str]]:
        """批量获取试算快照并按单源隔离连接、请求与映射失败。

        Args: sources, period, granularity, timezone。
        """
        if not sources:
            return {}, {}
        zone = ZoneInfo(timezone)
        found: dict[str, SourceData] = {}
        errors: dict[str, str] = {}
        wanted: list[tuple[ReportApiSource, ApiRequest, datetime, datetime]] = (
            []
        )
        for source in sources:
            key = f"api:{source.code}"
            connection = self._connections.get(source.connection)
            if connection is None:
                errors[key] = (
                    f"API 连接「{source.connection}」未配置，请联系管理员"
                )
                continue
            try:
                request, since, until = build_api_request(
                    source, connection, period, granularity, timezone
                )
            except AppError as error:
                errors[key] = error.message
                continue
            wanted.append((source, request, since, until))
        if not wanted:
            return found, errors
        outcomes = await fetch_requests_partial(
            [item[1] for item in wanted], self._transport
        )
        for (source, _request, since, until), outcome in zip(
            wanted, outcomes, strict=True
        ):
            key = f"api:{source.code}"
            if isinstance(outcome, AppError):
                errors[key] = outcome.message
                continue
            try:
                found[key] = _mapped(outcome, source, since, until, zone)
            except ReportInvalid as error:
                errors[key] = f"数据来源「{source.name}」：{error.message}"
        return found, errors


async def fetch_api_sources(
    sources: Sequence[ReportApiSource],
    connections: Sequence[ReportApiConnection],
    period: str,
    granularity: Granularity,
    timezone: str,
) -> dict[str, SourceData]:
    """生成或试算时获取报告 API 快照。

    Args: sources, connections, period, granularity, timezone。
    """
    return await ApiSourceReader(connections).fetch(
        sources, period, granularity, timezone
    )


async def fetch_api_sources_partial(
    sources: Sequence[ReportApiSource],
    connections: Sequence[ReportApiConnection],
    period: str,
    granularity: Granularity,
    timezone: str,
) -> tuple[dict[str, SourceData], dict[str, str]]:
    """试算时批量获取报告 API 快照并隔离单个来源的失败。

    Args: sources, connections, period, granularity, timezone。
    """
    return await ApiSourceReader(connections).fetch_partial(
        sources, period, granularity, timezone
    )
