"""提供 TDengine 错误分类、时间戳与转义纯函数、STMT2 参数载体及驱动隔离层。"""

from __future__ import annotations

import importlib
import re
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from types import MappingProxyType, ModuleType
from typing import Any, Literal, Protocol, cast

from lib.errors.base import DependencyUnavailable
from lib.utils.timeutils import to_utc

_DEPENDENCY = "tdengine"  # 下游依赖标识
_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)  # Unix 纪元零点时刻
_ONE_MICROSECOND = timedelta(microseconds=1)  # 单微秒步长
_UTC_TEXT_SUFFIX = " UTC"  # 服务端返回 UTC 时间字符串的尾部标识
_UTC_SUFFIX_LEN = len(_UTC_TEXT_SUFFIX)  # 服务端 UTC 时间后缀字节长度
_FROM_ISO_FORMAT = datetime.fromisoformat  # 缓存 C 层 ISO 时间解析入口
_IDENT_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,191}$")  # 合法标识符模式
_VENDOR_CODE_PATTERN = re.compile(  # 驱动十六进制错误码提取模式
    r"\[0x([0-9A-Fa-f]+)\]"
)

_TIMEOUT_CODES = frozenset({0xE004})  # WebSocket 接收超时错误码集合
_DATA_ERROR_CODES = frozenset(  # 数据、长度、时间越界与语法错误码集合
    {0x060B, 0x2653, 0x2642, 0x2802, 0x2600, 0x0216, 0x2655, 0x2679}
)
_CONNECTION_CODES = frozenset({0xE001, 0x000B, 0x000C})  # 连接故障错误码集合
_DATA_ERROR_TYPE_NAMES = frozenset(  # 数据类驱动异常类型名集合
    {"DataError", "ProgrammingError"}
)

TdengineValueKind = Literal[
    "timestamp_us",
    "double",
    "varchar",
    "nchar",
    "varbinary",
    "bool",
    "bigint",
]

_TAG_CONVERTER_NAMES: tuple[
    tuple[TdengineValueKind, str], ...
] = (  # 标签转换表
    ("double", "double_to_tag"),
    ("varchar", "varchar_to_tag"),
    ("nchar", "nchar_to_tag"),
    ("varbinary", "varbinary_to_tag"),
    ("bool", "bool_to_tag"),
    ("bigint", "big_int_to_tag"),
)
_COLUMN_CONVERTER_NAMES: tuple[
    tuple[TdengineValueKind, str], ...
] = (  # 列转换表
    ("timestamp_us", "micros_timestamps_to_column"),
    ("double", "doubles_to_column"),
    ("varchar", "varchar_to_column"),
    ("nchar", "nchar_to_column"),
    ("varbinary", "varbinary_to_column"),
    ("bool", "bools_to_column"),
    ("bigint", "big_ints_to_column"),
)


class TdengineErrorKind(StrEnum):
    """表示 TDengine 客户端调用异常的归一化分类。"""

    CONNECTION = "connection"
    AUTH = "auth"
    DATABASE_NOT_FOUND = "database_not_found"
    TABLE_NOT_FOUND = "table_not_found"
    DATA_ERROR = "data_error"
    TIMEOUT = "timeout"
    UNKNOWN = "unknown"


_EXACT_VENDOR_KINDS: MappingProxyType[int, TdengineErrorKind] = (  # 精确码映射
    MappingProxyType(
        {
            0x0357: TdengineErrorKind.AUTH,
            0x0388: TdengineErrorKind.DATABASE_NOT_FOUND,
            0x2603: TdengineErrorKind.TABLE_NOT_FOUND,
            0x2662: TdengineErrorKind.TABLE_NOT_FOUND,
        }
    )
)


class TdengineError(DependencyUnavailable):
    """表示 TDengine 客户端操作失败并携带分类与可重试元数据。"""

    def __init__(
        self,
        message: str,
        *,
        kind: TdengineErrorKind,
        vendor_code: int | None = None,
        is_retryable: bool = False,
        context: dict[str, object] | None = None,
    ) -> None:
        """初始化 TDengine 异常实例及结构化诊断元数据。

        Args: message, kind, vendor_code, is_retryable, context。
        """
        merged: dict[str, object] = {
            "dependency": _DEPENDENCY,
            "error_kind": kind.value,
        }
        if vendor_code is not None:
            merged["vendor_code"] = f"0x{vendor_code:04X}"
        if context:
            merged.update(context)
        super().__init__(message, context=merged)
        self.kind = kind
        self.vendor_code = vendor_code
        self.is_retryable = is_retryable

    @property
    def is_table_not_found(self) -> bool:
        """判断当前错误是否表示目标表不存在。"""
        return self.kind is TdengineErrorKind.TABLE_NOT_FOUND

    @property
    def is_data_error(self) -> bool:
        """判断当前错误是否属于不可重试的数据或语句错误。"""
        return self.kind is TdengineErrorKind.DATA_ERROR

    @property
    def is_connection_error(self) -> bool:
        """判断当前错误是否属于连接故障或调用超时。"""
        return self.kind in (
            TdengineErrorKind.CONNECTION,
            TdengineErrorKind.TIMEOUT,
        )


def classify_tdengine_error(
    error: BaseException, *, is_write: bool = False
) -> tuple[TdengineErrorKind, int | None, bool]:
    """将底层驱动异常归一化为错误类别、十六进制厂商码与可重试标记。

    Args: error, is_write。
    """
    text = str(error)
    matched = _VENDOR_CODE_PATTERN.search(text)
    vendor_code = int(matched.group(1), 16) if matched is not None else None
    if isinstance(error, TimeoutError) or vendor_code in _TIMEOUT_CODES:
        return TdengineErrorKind.TIMEOUT, vendor_code, not is_write
    if vendor_code is not None and vendor_code in _EXACT_VENDOR_KINDS:
        return _EXACT_VENDOR_KINDS[vendor_code], vendor_code, False
    type_name = type(error).__name__
    if (
        vendor_code in _DATA_ERROR_CODES
        or isinstance(
            error, ValueError | TypeError | OverflowError | UnicodeError
        )
        or type_name in _DATA_ERROR_TYPE_NAMES
    ):
        return TdengineErrorKind.DATA_ERROR, vendor_code, False
    if (
        vendor_code in _CONNECTION_CODES
        or isinstance(error, OSError)
        or type_name == "ConnectionError"
        or "already closed" in text.lower()
    ):
        return TdengineErrorKind.CONNECTION, vendor_code, not is_write
    return TdengineErrorKind.UNKNOWN, vendor_code, False


def to_tdengine_error(error: BaseException, *, is_write: bool) -> TdengineError:
    """将底层异常转换为结构化且不含敏感凭据的 TdengineError。

    Args: error, is_write。
    """
    if isinstance(error, TdengineError):
        return error
    kind, vendor_code, is_retryable = classify_tdengine_error(
        error, is_write=is_write
    )
    suffix = f" [0x{vendor_code:04X}]" if vendor_code is not None else ""
    return TdengineError(
        f"TDengine 操作失败（{kind.value}）{suffix}",
        kind=kind,
        vendor_code=vendor_code,
        is_retryable=is_retryable,
    )


def datetime_to_us(moment: datetime) -> int:
    """使用精确整数运算将时间对象换算为 UTC 微秒时间戳。

    Args: moment。
    """
    return (to_utc(moment) - _EPOCH_UTC) // _ONE_MICROSECOND


def _parse_timestamp_text(raw: str) -> datetime:
    """对含空白或非标准 UTC 尾缀的时间戳文本执行通用解析并归一至 UTC。

    Args: raw。
    """
    stripped = raw.strip()
    if not stripped:
        raise ValueError("时间戳字符串不能为空")
    if stripped.endswith(_UTC_TEXT_SUFFIX):
        return _FROM_ISO_FORMAT(f"{stripped[:-_UTC_SUFFIX_LEN]}Z")
    return to_utc(_FROM_ISO_FORMAT(stripped))


def parse_tdengine_timestamp(raw: object) -> datetime:
    """将驱动返回的时间戳值解析为保留微秒精度的 UTC 时间对象。

    Args: raw。
    """
    if isinstance(raw, str):
        if raw.endswith(_UTC_TEXT_SUFFIX):
            try:
                return _FROM_ISO_FORMAT(f"{raw[:-_UTC_SUFFIX_LEN]}Z")
            except ValueError:
                return _parse_timestamp_text(raw)
        return _parse_timestamp_text(raw)
    if isinstance(raw, datetime):
        return to_utc(raw)
    if isinstance(raw, int) and not isinstance(raw, bool):
        return _EPOCH_UTC + timedelta(microseconds=raw)
    raise TypeError(f"不支持的时间戳类型：{type(raw).__name__}")


def quote_tdengine_ident(name: str) -> str:
    """校验标识符字符白名单并包裹反引号。

    Args: name。
    """
    if _IDENT_PATTERN.fullmatch(name) is None:
        raise ValueError(f"非法的 TDengine 标识符：{name!r}")
    return f"`{name}`"


def quote_tdengine_str(value: str) -> str:
    """校验并转义字符串字面量，输出单引号包裹的安全 SQL 字符串。

    Args: value。
    """
    if "\x00" in value:
        raise ValueError("字符串字面量不允许包含空字节")
    escaped = value.replace("\\", "\\\\").replace("'", "\\'")
    return f"'{escaped}'"


@dataclass(frozen=True)
class TdengineTagParam:
    """描述单个 STMT2 子表标签的类型与绑定值。"""

    kind: TdengineValueKind
    value: object


@dataclass(frozen=True)
class TdengineColumnParam:
    """描述单列 STMT2 批量数据的类型与列值序列。"""

    kind: TdengineValueKind
    values: Sequence[object]


@dataclass(frozen=True)
class TdengineStmt2Batch:
    """描述单张子表（或无标签目标表）的一组 STMT2 批量写入参数。"""

    table_name: str | None
    tags: tuple[TdengineTagParam, ...]
    columns: tuple[TdengineColumnParam, ...]


class TdengineFieldProtocol(Protocol):
    """定义驱动查询结果集列元数据协议。"""

    def name(self) -> str:
        """返回列名文本。"""
        ...


class TdengineResultProtocol(Protocol):
    """定义驱动查询返回结果集协议。"""

    @property
    def fields(self) -> Sequence[TdengineFieldProtocol]:
        """返回结果集列元数据序列。"""
        ...

    def __iter__(self) -> Iterator[Sequence[object]]:
        """迭代产出每一行元组的列值序列。"""
        ...


class TdengineStmt2Protocol(Protocol):
    """定义驱动 STMT2 预编译语句句柄协议。"""

    def prepare(self, sql: str) -> None:
        """向服务端预编译指定参数化语句。Args: sql。"""
        ...

    def bind(self, params: Sequence[object]) -> None:
        """绑定待写入的子表与列参数视图列表。Args: params。"""
        ...

    def execute(self) -> int:
        """提交当前绑定批次并返回影响行数。"""
        ...

    def close(self) -> None:
        """关闭预编译语句句柄并释放远端资源。"""
        ...


class TdengineConnectionProtocol(Protocol):
    """定义单个底层 WebSocket 连接句柄协议。"""

    def query(self, sql: str) -> TdengineResultProtocol:
        """执行查询语句并返回结果集对象。Args: sql。"""
        ...

    def execute(self, sql: str) -> int:
        """执行非查询语句并返回影响行数。Args: sql。"""
        ...

    def stmt2_statement(self) -> TdengineStmt2Protocol:
        """在当前连接上创建新的 STMT2 预编译句柄。"""
        ...

    def close(self) -> None:
        """关闭连接并释放网络资源。"""
        ...


class TdengineDriverProtocol(Protocol):
    """定义客户端与底层 TDengine WebSocket 驱动之间的强类型隔离协议。"""

    def connect(self, dsn: str) -> TdengineConnectionProtocol:
        """按连接串建立新的物理连接。Args: dsn。"""
        ...

    def build_tag(self, kind: TdengineValueKind, value: object) -> object:
        """将单个标签值转换为驱动标签参数视图。Args: kind, value。"""
        ...

    def build_column(
        self, kind: TdengineValueKind, values: Sequence[object]
    ) -> object:
        """将列值序列转换为驱动列参数视图。Args: kind, values。"""
        ...

    def build_bind_param(
        self,
        *,
        table_name: str | None,
        tags: Sequence[object] | None,
        columns: Sequence[object],
    ) -> object:
        """组装单个目标表的 STMT2 绑定参数对象。

        Args: table_name, tags, columns。
        """
        ...


def _resolve_member(target: object, member_name: str) -> object:
    """按名称提取动态加载模块或对象的成员。Args: target, member_name。"""
    return getattr(target, member_name)


def _resolve_callable(target: object, member_name: str) -> Callable[..., Any]:
    """按名称提取可调用成员并校验其可调用性。Args: target, member_name。"""
    member = _resolve_member(target, member_name)
    if not callable(member):
        raise TypeError(f"TDengine 驱动成员 {member_name} 不可调用")
    return cast("Callable[..., Any]", member)


class _TaoswsDriver:
    """将动态加载的 taosws 驱动模块封装为强类型协议实现。"""

    def __init__(self, module: ModuleType) -> None:
        """绑定底层驱动模块并建立参数转换分派表。Args: module。"""
        self._connect = cast(
            "Callable[[str], TdengineConnectionProtocol]",
            _resolve_callable(module, "connect"),
        )
        precision_enum = _resolve_member(module, "PyPrecision")
        microseconds = _resolve_member(precision_enum, "Microseconds")
        timestamp_tag_fn = cast(
            "Callable[[object, object], object]",
            _resolve_callable(module, "timestamp_to_tag"),
        )
        self._tag_builders: dict[
            TdengineValueKind, Callable[[object], object]
        ] = {
            "timestamp_us": lambda value: timestamp_tag_fn(value, microseconds),
            **{
                kind: cast(
                    "Callable[[object], object]",
                    _resolve_callable(module, name),
                )
                for kind, name in _TAG_CONVERTER_NAMES
            },
        }
        self._column_builders: dict[
            TdengineValueKind, Callable[[list[object]], object]
        ] = {
            kind: cast(
                "Callable[[list[object]], object]",
                _resolve_callable(module, name),
            )
            for kind, name in _COLUMN_CONVERTER_NAMES
        }
        self._bind_param_fn = _resolve_callable(module, "stmt2_bind_param_view")

    def connect(self, dsn: str) -> TdengineConnectionProtocol:
        """按连接串建立底层 WebSocket 物理连接。Args: dsn。"""
        return self._connect(dsn)

    def build_tag(self, kind: TdengineValueKind, value: object) -> object:
        """按声明类型构造单个标签绑定视图。Args: kind, value。"""
        return self._tag_builders[kind](value)

    def build_column(
        self, kind: TdengineValueKind, values: Sequence[object]
    ) -> object:
        """按声明类型构造单列批量绑定视图。Args: kind, values。"""
        return self._column_builders[kind](list(values))

    def build_bind_param(
        self,
        *,
        table_name: str | None,
        tags: Sequence[object] | None,
        columns: Sequence[object],
    ) -> object:
        """组装驱动单子表 STMT2 绑定参数视图。

        Args: table_name, tags, columns。
        """
        return self._bind_param_fn(
            table_name=table_name,
            tags=list(tags) if tags is not None else None,
            columns=list(columns),
        )


def load_taosws_driver() -> TdengineDriverProtocol:
    """动态加载官方 taosws 驱动并封装为强类型适配器。"""
    try:
        module = importlib.import_module("taosws")
    except ModuleNotFoundError as error:
        raise TdengineError(
            "未安装 TDengine WebSocket 驱动 taos-ws-py",
            kind=TdengineErrorKind.CONNECTION,
            is_retryable=False,
        ) from error
    return _TaoswsDriver(module)


def build_stmt2_params(
    driver: TdengineDriverProtocol, batches: Sequence[TdengineStmt2Batch]
) -> list[object]:
    """将强类型批量写入载体转换为驱动 STMT2 绑定参数列表。

    Args: driver, batches。
    """
    params: list[object] = []
    for batch in batches:
        tags = (
            [driver.build_tag(tag.kind, tag.value) for tag in batch.tags]
            if batch.tags
            else None
        )
        columns = [
            driver.build_column(column.kind, column.values)
            for column in batch.columns
        ]
        params.append(
            driver.build_bind_param(
                table_name=batch.table_name, tags=tags, columns=columns
            )
        )
    return params
