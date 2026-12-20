"""提供西门子 S7 只读采集的连接参数、端点与点位寻址校验。"""

import ipaddress
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, Self, cast
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator

from collectwire.datatypes import DataType

S7Area = Literal["db", "i", "q", "m", "v"]
S7ProtocolArea = Literal["db", "i", "q", "m"]
S7PlcModel = Literal[
    "s7_1200",
    "s7_1500",
    "s7_300",
    "s7_400",
    "s7_200_smart",
    "custom",
]
S7ConnectionMode = Literal["rack_slot", "tsap"]
S7ConnectionType = Literal["pg", "op", "s7_basic"]
S7ValueKind = Literal[
    "bool",
    "int8",
    "uint8",
    "int16",
    "uint16",
    "int32",
    "uint32",
    "float32",
    "float64",
    "time",
    "string",
    "char",
]

ADDRESS_PARTS = 3  # 地址分段数量
ADDRESS_SPACE_SIZE = 65_536  # 字节地址空间上限
MIN_DB_NUMBER = 1  # 最小 DB 块编号
MAX_DB_NUMBER = 65_535  # 最大 DB 块编号
MAX_BIT_OFFSET = 7  # 最大位偏移
S7_PDU_HEADER_OVERHEAD = 18  # S7 PDU 协议头开销字节数
BIT_OFFSET_PARTS = 2  # 位偏移分段数量
MIN_PDU_BYTES = 240  # 最小 PDU 字节数
MAX_PDU_BYTES = 960  # 最大 PDU 字节数
MAX_STRING_LENGTH = 200  # 最大字符串字节长度
MAX_GAP_BYTES = 16  # 最大合并读取间隙字节数
MAX_REQUESTS_PER_CYCLE = 16  # 单周期最大请求数
MIN_S7_POLL_INTERVAL_MS = 1000  # 最小轮询周期（毫秒）
S7_DEFAULT_PORT = 102  # S7 默认端口

S7_CONNECTION_TYPE_CODES: Mapping[S7ConnectionType, int] = {  # 连接类型编码
    "pg": 1,
    "op": 2,
    "s7_basic": 3,
}

FIXED_KINDS: Mapping[str, tuple[int, DataType]] = {  # 定长数据类型定义
    "bool": (1, "bool"),
    "int8": (1, "int"),
    "uint8": (1, "int"),
    "int16": (2, "int"),
    "uint16": (2, "int"),
    "int32": (4, "int"),
    "uint32": (4, "int"),
    "float32": (4, "float"),
    "float64": (8, "float"),
    "time": (4, "int"),
}

_DB_AREA_PATTERN = re.compile(r"^db([1-9]\d*)$")  # DB 存储区匹配正则
_STRING_KIND_PATTERN = re.compile(r"^(string|char)\[([1-9]\d*)\]$")  # 文本正则
_TSAP_PATTERN = re.compile(r"^[0-9a-fA-F]{4}$")  # TSAP 格式匹配正则
_DIGITS_PATTERN = re.compile(r"^\d+$")  # 纯数字匹配正则


class S7AddressInvalid(ValueError):
    """S7 点位寻址串不满足受支持的只读语法。"""


class S7ConfigInvalid(ValueError):
    """S7 数据源端点或连接参数不合法。"""


@dataclass(frozen=True)
class S7Address:
    """已验证的西门子 S7 点位地址。"""

    area: S7Area
    db_number: int
    byte_offset: int
    bit_offset: int | None
    kind: S7ValueKind
    str_length: int | None = None

    @property
    def protocol_area(self) -> S7ProtocolArea:
        """返回对应的 S7 协议存储区。"""
        if self.area == "v":
            return "db"
        return self.area

    @property
    def protocol_db_number(self) -> int:
        """返回对应的 S7 协议 DB 块编号。"""
        if self.area == "v":
            return 1
        return self.db_number

    @property
    def byte_size(self) -> int:
        """返回点位占用的字节宽度。"""
        if self.kind == "string":
            return (self.str_length or 0) + 2
        if self.kind == "char":
            return self.str_length or 0
        return FIXED_KINDS[self.kind][0]

    @property
    def data_type(self) -> DataType:
        """返回点位对应的平台数据类型。"""
        if self.kind in ("string", "char"):
            return "string"
        return FIXED_KINDS[self.kind][1]

    @property
    def canonical(self) -> str:
        """返回规范化的 S7 寻址串。"""
        area_text = (
            f"DB{self.db_number}" if self.area == "db" else self.area.upper()
        )
        offset_text = (
            f"{self.byte_offset}.{self.bit_offset}"
            if self.bit_offset is not None
            else str(self.byte_offset)
        )
        kind_text = (
            f"{self.kind}[{self.str_length}]"
            if self.str_length is not None
            else self.kind
        )
        return f"{area_text}:{offset_text}:{kind_text}"


def parse_s7_endpoint(endpoint: str) -> tuple[str, int, str]:
    """校验 `s7://IP:端口` 端点并返回 `(host, port, netloc)`。

    Args: endpoint。
    """
    parsed = urlsplit(endpoint.strip())
    if (
        parsed.scheme != "s7"
        or parsed.hostname is None
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
    ):
        raise S7ConfigInvalid("Endpoint 必须是 s7://IP:端口")
    try:
        port = parsed.port
    except ValueError as error:
        raise S7ConfigInvalid("S7 端口不合法") from error
    if port is None or port <= 0:
        raise S7ConfigInvalid("S7 Endpoint 必须明确指定端口（如 102）")
    try:
        ipaddress.ip_address(parsed.hostname)
    except ValueError as error:
        raise S7ConfigInvalid("S7 目标必须是明确的 IP 地址") from error
    return parsed.hostname, port, parsed.netloc


def _parse_area(raw: str) -> tuple[S7Area, int]:
    """解析 S7 存储区及 DB 块编号。

    Args: raw。
    """
    if raw in ("i", "q", "m", "v"):
        return cast(S7Area, raw), 0
    matched = _DB_AREA_PATTERN.fullmatch(raw)
    if matched is None:
        raise S7AddressInvalid("存储区必须是 DB<编号>、I、Q、M 或 V")
    db_number = int(matched.group(1))
    if not MIN_DB_NUMBER <= db_number <= MAX_DB_NUMBER:
        raise S7AddressInvalid("DB 块编号必须在 1..65535")
    return "db", db_number


def _parse_kind(raw: str) -> tuple[S7ValueKind, int | None, int]:
    """解析 S7 数据类型、字符串长度与字节宽度。

    Args: raw。
    """
    if raw in FIXED_KINDS:
        return cast(S7ValueKind, raw), None, FIXED_KINDS[raw][0]
    matched = _STRING_KIND_PATTERN.fullmatch(raw)
    if matched is None:
        raise S7AddressInvalid("S7 数据类型不受支持")
    kind = cast(S7ValueKind, matched.group(1))
    length = int(matched.group(2))
    if not 1 <= length <= MAX_STRING_LENGTH:
        raise S7AddressInvalid(
            f"字符串长度必须在 1..{MAX_STRING_LENGTH} 字节内"
        )
    byte_size = length + 2 if kind == "string" else length
    return kind, length, byte_size


def _parse_offset(
    raw: str, *, is_bit_addressed: bool
) -> tuple[int, int | None]:
    """解析 S7 字节偏移与可选位偏移。

    Args: raw, is_bit_addressed。
    """
    if is_bit_addressed:
        parts = raw.split(".")
        if len(parts) != BIT_OFFSET_PARTS or not (
            _DIGITS_PATTERN.fullmatch(parts[0])
            and _DIGITS_PATTERN.fullmatch(parts[1])
        ):
            raise S7AddressInvalid("bool 类型偏移必须是 字节.位（如 0.3）")
        byte_offset = int(parts[0])
        bit_offset = int(parts[1])
        if not 0 <= bit_offset <= MAX_BIT_OFFSET:
            raise S7AddressInvalid("位偏移必须在 0..7")
    else:
        if not _DIGITS_PATTERN.fullmatch(raw):
            raise S7AddressInvalid("非 bool 类型偏移必须是十进制字节整数")
        byte_offset = int(raw)
        bit_offset = None
    if not 0 <= byte_offset < ADDRESS_SPACE_SIZE:
        raise S7AddressInvalid("字节偏移必须在 0..65535")
    return byte_offset, bit_offset


def parse_s7_address(address: str) -> S7Address:
    """解析 `存储区:偏移:类型` 形式的 S7 寻址串。

    Args: address。
    """
    parts = address.strip().lower().split(":")
    if len(parts) != ADDRESS_PARTS:
        raise S7AddressInvalid(
            "地址必须是 存储区:偏移:类型（如 DB10:0:float32 或 DB10:4.0:bool）"
        )
    raw_area, raw_offset, raw_kind = parts
    area, db_number = _parse_area(raw_area)
    kind, str_length, byte_size = _parse_kind(raw_kind)
    byte_offset, bit_offset = _parse_offset(
        raw_offset, is_bit_addressed=kind == "bool"
    )
    if byte_offset + byte_size > ADDRESS_SPACE_SIZE:
        raise S7AddressInvalid("数据宽度越过地址空间上限（65536 字节）")
    return S7Address(
        area=area,
        db_number=db_number,
        byte_offset=byte_offset,
        bit_offset=bit_offset,
        kind=kind,
        str_length=str_length,
    )


class S7Options(BaseModel):
    """西门子 S7 连接的非秘密配置参数。"""

    model_config = ConfigDict(frozen=True, extra="forbid")

    plc_model: S7PlcModel = "s7_1200"
    connection_mode: S7ConnectionMode = "rack_slot"
    rack: int = Field(default=0, ge=0, le=7)
    slot: int = Field(default=1, ge=0, le=31)
    local_tsap: str = "0100"
    remote_tsap: str = "0200"
    connection_type: S7ConnectionType = "op"
    max_pdu_bytes: int = Field(
        default=MIN_PDU_BYTES, ge=MIN_PDU_BYTES, le=MAX_PDU_BYTES
    )
    max_gap_bytes: int = Field(default=0, ge=0, le=MAX_GAP_BYTES)
    max_requests_per_cycle: int = Field(
        default=4, ge=1, le=MAX_REQUESTS_PER_CYCLE
    )

    @field_validator("local_tsap", "remote_tsap")
    @classmethod
    def validate_tsap(cls, value: str) -> str:
        """校验并规范化 TSAP 地址。

        Args: value。
        """
        normalized = value.strip().lower()
        if not _TSAP_PATTERN.fullmatch(normalized):
            raise ValueError("TSAP 必须是 4 位十六进制数（如 0100、0200）")
        return normalized

    @classmethod
    def from_options(cls, options: Mapping[str, str]) -> Self:
        """解析并校验数据源 S7 连接参数。

        Args: options。
        """
        try:
            return cls.model_validate(dict(options))
        except ValueError as error:
            raise S7ConfigInvalid("S7 连接参数不合法") from error

    @property
    def local_tsap_int(self) -> int:
        """返回本地 TSAP 的整数表示。"""
        return int(self.local_tsap, 16)

    @property
    def remote_tsap_int(self) -> int:
        """返回远端 TSAP 的整数表示。"""
        return int(self.remote_tsap, 16)

    @property
    def connection_type_code(self) -> int:
        """返回连接类型对应的协议编码。"""
        return S7_CONNECTION_TYPE_CODES[self.connection_type]

    def max_read_bytes(self, negotiated_pdu: int | None = None) -> int:
        """计算单次读取请求允许的最大字节负载。

        Args: negotiated_pdu。
        """
        effective = self.max_pdu_bytes
        if negotiated_pdu is not None and negotiated_pdu >= MIN_PDU_BYTES:
            effective = min(effective, negotiated_pdu)
        return effective - S7_PDU_HEADER_OVERHEAD
