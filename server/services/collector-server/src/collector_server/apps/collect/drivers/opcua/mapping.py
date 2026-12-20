"""提供 OPC UA 时间戳、质量、数据类型与异常分类映射能力。"""

from collections.abc import Sequence
from datetime import UTC, datetime

from asyncua import ua
from asyncua.ua.uaerrors import (
    BadAttributeIdInvalid,
    BadCertificateInvalid,
    BadCertificateTimeInvalid,
    BadCertificateUntrusted,
    BadCertificateUriInvalid,
    BadIdentityTokenInvalid,
    BadIdentityTokenRejected,
    BadNodeIdInvalid,
    BadNodeIdUnknown,
    BadNotReadable,
    BadNotWritable,
    BadSecurityChecksFailed,
    BadSecurityPolicyRejected,
    BadServerUriInvalid,
    BadTypeMismatch,
    BadUserAccessDenied,
    BadUserSignatureInvalid,
    BadWriteNotSupported,
    UaStringParsingError,
)

from collector_server.apps.collect.drivers.base import ErrorCategory
from collector_server.apps.collect.errors import CollectError
from collectwire import DataType
from timeseries import Quality


class SecureChannelRejected(CollectError):
    """现场端点拒绝采集器的加密握手。"""


# 认证或安全策略错误集合
_AUTH_ERRORS = (
    SecureChannelRejected,
    BadUserAccessDenied,
    BadUserSignatureInvalid,
    BadIdentityTokenInvalid,
    BadIdentityTokenRejected,
    BadCertificateInvalid,
    BadCertificateTimeInvalid,
    BadCertificateUntrusted,
    BadCertificateUriInvalid,
    BadSecurityChecksFailed,
    BadSecurityPolicyRejected,
)


class UnsupportedSecurity(CollectError, ValueError):
    """驱动无法按给定的安全设置建立连接。"""


# 配置或寻址错误集合
_CONFIG_ERRORS = (
    UnsupportedSecurity,
    BadServerUriInvalid,
    BadNodeIdUnknown,
    BadNodeIdInvalid,
    BadAttributeIdInvalid,
    BadTypeMismatch,
    BadNotReadable,
    BadNotWritable,
    BadWriteNotSupported,
    UaStringParsingError,
)


# 内建类型标识与值类型映射表
_DATA_TYPE_BY_BUILTIN: dict[int, DataType] = {
    ua.ObjectIds.Boolean: "bool",
    ua.ObjectIds.SByte: "int",
    ua.ObjectIds.Byte: "int",
    ua.ObjectIds.Int16: "int",
    ua.ObjectIds.UInt16: "int",
    ua.ObjectIds.Int32: "int",
    ua.ObjectIds.UInt32: "int",
    ua.ObjectIds.Int64: "int",
    ua.ObjectIds.UInt64: "int",
    ua.ObjectIds.Integer: "int",
    ua.ObjectIds.UInteger: "int",
    ua.ObjectIds.Enumeration: "int",
    ua.ObjectIds.Float: "float",
    ua.ObjectIds.Double: "float",
    ua.ObjectIds.Number: "float",
    ua.ObjectIds.String: "string",
    ua.ObjectIds.LocalizedText: "string",
}
_BUILTIN_NAMESPACE = 0  # 内建类型命名空间索引
MAX_NAMESPACE_INDEX = (1 << 16) - 1  # 命名空间索引上限
MAX_NUMERIC_NODE_ID = (1 << 32) - 1  # 数字节点标识上限


def data_types_of(
    addresses: Sequence[str], values: Sequence[ua.DataValue]
) -> dict[str, DataType]:
    """映射各点位地址对应的已知值类型。

    Args: addresses, values。
    """
    found: dict[str, DataType] = {}
    for address, value in zip(addresses, values, strict=False):
        data_type = _data_type_of(value)
        if data_type is not None:
            found[address] = data_type
    return found


def _data_type_of(value: ua.DataValue) -> DataType | None:
    """将单个属性读值映射为业务值类型。

    Args: value。
    """
    if quality_of(value.StatusCode) != "good" or value.Value is None:
        return None
    node_id: object = value.Value.Value
    if (
        not isinstance(node_id, ua.NodeId)
        or node_id.NamespaceIndex != _BUILTIN_NAMESPACE
        or not isinstance(node_id.Identifier, int)
    ):
        return None
    return _DATA_TYPE_BY_BUILTIN.get(node_id.Identifier)


def quality_of(status: ua.StatusCode | None) -> Quality:
    """将协议状态码映射为统一采样质量。

    Args: status。
    """
    if status is None:
        return "bad"
    if status.is_good():
        return "good"
    if status.is_uncertain():
        return "uncertain"
    return "bad"


def timestamp_ms_of(value: ua.DataValue, *, fallback_ms: int) -> int:
    """提取读数的 UTC 毫秒时间戳。

    Args: value, fallback_ms。
    """
    moment = value.SourceTimestamp or value.ServerTimestamp
    if moment is None:
        return fallback_ms
    return _epoch_ms(moment)


def _epoch_ms(moment: datetime) -> int:
    """将时间对象转换为 UTC 毫秒时间戳。

    Args: moment。
    """
    aware = moment if moment.tzinfo is not None else moment.replace(tzinfo=UTC)
    return int(aware.timestamp() * 1000)


def category_of(error: BaseException) -> ErrorCategory:
    """将采集异常归类为标准错误类别。

    Args: error。
    """
    if isinstance(error, _AUTH_ERRORS):
        return "auth"
    if isinstance(error, _CONFIG_ERRORS):
        return "config"
    return "transient"


def node_id_of(address: str) -> ua.NodeId:
    """将点位寻址串解析并校验为节点标识。

    Args: address。
    """
    # pyright: ignore 的理由 —— asyncua 的 from_string 形参标成 Unknown
    node_id = ua.NodeId.from_string(  # pyright: ignore[reportUnknownMemberType]
        address
    )
    if not 0 <= node_id.NamespaceIndex <= MAX_NAMESPACE_INDEX:
        raise UaStringParsingError("OPC UA 命名空间索引超出范围")
    identifier = node_id.Identifier
    if (
        isinstance(identifier, int)
        and not 0 <= identifier <= MAX_NUMERIC_NODE_ID
    ):
        raise UaStringParsingError("OPC UA 数字节点标识超出范围")
    return node_id
