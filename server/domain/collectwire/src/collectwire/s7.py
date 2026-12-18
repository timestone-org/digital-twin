"""只读西门子 S7 采集的连接参数、端点与点位寻址静态校验（零网络 IO）。"""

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

ADDRESS_PARTS = 3
ADDRESS_SPACE_SIZE = 65_536
MIN_DB_NUMBER = 1
MAX_DB_NUMBER = 65_535
MAX_BIT_OFFSET = 7
# 240B 最小 S7 PDU 扣除 18B 协议头后剩 222B；上限 200B 防单点跨包
S7_PDU_HEADER_OVERHEAD = 18
BIT_OFFSET_PARTS = 2
MIN_PDU_BYTES = 240
MAX_PDU_BYTES = 960
MAX_STRING_LENGTH = 200
MAX_GAP_BYTES = 16
MAX_REQUESTS_PER_CYCLE = 16
MIN_S7_POLL_INTERVAL_MS = 1000
S7_DEFAULT_PORT = 102

S7_CONNECTION_TYPE_CODES: Mapping[S7ConnectionType, int] = {
    "pg": 1,
    "op": 2,
    "s7_basic": 3,
}

FIXED_KINDS: Mapping[str, tuple[int, DataType]] = {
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

_DB_AREA_PATTERN = re.compile(r"^db([1-9]\d*)$")
_STRING_KIND_PATTERN = re.compile(r"^(string|char)\[([1-9]\d*)\]$")
_TSAP_PATTERN = re.compile(r"^[0-9a-fA-F]{4}$")
_DIGITS_PATTERN = re.compile(r"^\d+$")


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
        """映射到 S7 协议存储区（S7-200 Smart 的 V 区对应 DB1）。"""
        if self.area == "v":
            return "db"
        return self.area

    @property
    def protocol_db_number(self) -> int:
        """映射到 S7 协议 DB 号（V 区固定返回 1）。"""
        if self.area == "v":
            return 1
        return self.db_number

    @property
    def byte_size(self) -> int:
        """占用的字节宽度。"""
        if self.kind == "string":
            return (self.str_length or 0) + 2
        if self.kind == "char":
            return self.str_length or 0
        return FIXED_KINDS[self.kind][0]

    @property
    def data_type(self) -> DataType:
        """解码后的平台点位类型。"""
        if self.kind in ("string", "char"):
            return "string"
        return FIXED_KINDS[self.kind][1]

    @property
    def canonical(self) -> str:
        """规范化寻址串。"""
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
    """西门子 S7 连接的非秘密配置，platform 与 collector 共用校验。"""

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
        normalized = value.strip().lower()
        if not _TSAP_PATTERN.fullmatch(normalized):
            raise ValueError("TSAP 必须是 4 位十六进制数（如 0100、0200）")
        return normalized

    @classmethod
    def from_options(cls, options: Mapping[str, str]) -> Self:
        """从数据源 options_json 解析并校验 S7 参数。

        Args: options。
        """
        try:
            return cls.model_validate(dict(options))
        except ValueError as error:
            raise S7ConfigInvalid("S7 连接参数不合法") from error

    @property
    def local_tsap_int(self) -> int:
        return int(self.local_tsap, 16)

    @property
    def remote_tsap_int(self) -> int:
        return int(self.remote_tsap, 16)

    @property
    def connection_type_code(self) -> int:
        return S7_CONNECTION_TYPE_CODES[self.connection_type]

    def max_read_bytes(self, negotiated_pdu: int | None = None) -> int:
        """计算单次读取请求允许的最大字节负载。

        Args: negotiated_pdu。
        """
        effective = self.max_pdu_bytes
        if negotiated_pdu is not None and negotiated_pdu >= MIN_PDU_BYTES:
            effective = min(effective, negotiated_pdu)
        return effective - S7_PDU_HEADER_OVERHEAD
