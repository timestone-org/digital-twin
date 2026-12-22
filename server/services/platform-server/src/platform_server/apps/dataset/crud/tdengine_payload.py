"""提供台账记录 JSON 分层载荷的自适应压缩编解码与键投影能力。"""

from __future__ import annotations

import json
import zlib
from dataclasses import dataclass
from typing import Any, cast

from timeseries import TDENGINE_DATASET_PAYLOAD_MAX_BYTES

RAW_FRAME_PREFIX = b"\x00"  # 未压缩 UTF-8 JSON 帧头字节
ZLIB_FRAME_PREFIX = b"\x01"  # zlib 压缩 UTF-8 JSON 帧头字节
COMPRESS_THRESHOLD_BYTES = 2048  # 触发 zlib 压缩的原始载荷字节阈值
ZLIB_LEVEL = 6  # zlib 压缩级别

_KEY_VALUES = "v"  # 原始值字典序列化键
_KEY_OVERRIDES = "o"  # 人工修正字典序列化键
_KEY_COMPUTED = "c"  # 公式计算值字典序列化键
_KEY_COMPUTE_ERROR = "e"  # 公式计算错误字典序列化键
_KEY_SAMPLES = "s"  # 聚合样本计数字典序列化键


@dataclass(frozen=True)
class RecordPayload:
    """表示台账单条记录的五层 JSON 载荷内容。"""

    values: dict[str, Any]
    overrides: dict[str, Any] | None = None
    computed: dict[str, Any] | None = None
    compute_error: dict[str, Any] | None = None
    samples: dict[str, Any] | None = None


def encode_payload(payload: RecordPayload) -> bytes:
    """将台账五层载荷编码为带帧头的自适应压缩字节流并校验容量上限。

    Args: payload。
    """
    envelope: dict[str, Any] = {
        _KEY_VALUES: payload.values,
        _KEY_OVERRIDES: payload.overrides,
        _KEY_COMPUTED: payload.computed,
        _KEY_COMPUTE_ERROR: payload.compute_error,
        _KEY_SAMPLES: payload.samples,
    }
    raw = json.dumps(
        envelope,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")
    framed = (
        RAW_FRAME_PREFIX + raw
        if len(raw) <= COMPRESS_THRESHOLD_BYTES
        else ZLIB_FRAME_PREFIX + zlib.compress(raw, level=ZLIB_LEVEL)
    )
    if len(framed) > TDENGINE_DATASET_PAYLOAD_MAX_BYTES:
        raise ValueError("台账单行序列化载荷超过 TDengine 单行上限")
    return framed


def decode_payload(raw: object) -> RecordPayload:
    """将带帧头的字节载荷还原为台账五层载荷结构。Args: raw。"""
    mapping = _parse_payload_mapping(raw)
    raw_values = mapping.get(_KEY_VALUES)
    values = (
        cast("dict[str, Any]", raw_values)
        if isinstance(raw_values, dict)
        else {}
    )
    return RecordPayload(
        values=values,
        overrides=_optional_dict(mapping.get(_KEY_OVERRIDES)),
        computed=_optional_dict(mapping.get(_KEY_COMPUTED)),
        compute_error=_optional_dict(mapping.get(_KEY_COMPUTE_ERROR)),
        samples=_optional_dict(mapping.get(_KEY_SAMPLES)),
    )


def decode_payload_layers(
    raw: object,
) -> tuple[dict[str, Any], dict[str, Any] | None, dict[str, Any] | None]:
    """直接解包载荷中的原始值、人工修正与公式计算三层字典。Args: raw。"""
    mapping = _parse_payload_mapping(raw)
    raw_values = mapping.get(_KEY_VALUES)
    values = (
        cast("dict[str, Any]", raw_values)
        if isinstance(raw_values, dict)
        else {}
    )
    return (
        values,
        _optional_dict(mapping.get(_KEY_OVERRIDES)),
        _optional_dict(mapping.get(_KEY_COMPUTED)),
    )


def pick_keys(
    mapping: dict[str, Any] | None, key_set: frozenset[str]
) -> dict[str, Any] | None:
    """从字典中投影指定键子集并严格保留显式 None 值键。

    Args: mapping, key_set。
    """
    if not isinstance(mapping, dict):
        return None
    picked = {key: mapping[key] for key in key_set if key in mapping}
    return picked or None


def _parse_payload_mapping(raw: object) -> dict[str, object]:
    """校验帧头、按需解压并解析台账载荷顶层 JSON 对象。Args: raw。"""
    blob = _coerce_bytes(raw)
    if not blob:
        raise ValueError("台账载荷字节流不能为空")
    prefix = blob[:1]
    body = blob[1:]
    if prefix == RAW_FRAME_PREFIX:
        decoded_bytes = body
    elif prefix == ZLIB_FRAME_PREFIX:
        decoded_bytes = zlib.decompress(body)
    else:
        raise ValueError(f"未知的台账载荷帧头字节：0x{prefix[0]:02x}")
    parsed: object = json.loads(decoded_bytes)
    if not isinstance(parsed, dict):
        raise ValueError("台账载荷顶层结构必须为对象")
    return cast("dict[str, object]", parsed)


def _coerce_bytes(raw: object) -> bytes:
    """将驱动返回的二进制列值规整为不可变 bytes。Args: raw。"""
    if isinstance(raw, bytes):
        return raw
    if isinstance(raw, bytearray):
        return bytes(raw)
    if isinstance(raw, memoryview):
        return raw.tobytes()
    raise TypeError(f"不支持的台账载荷类型：{type(raw).__name__}")


def _optional_dict(value: object) -> dict[str, Any] | None:
    """将可选对象收窄为字典或空值。Args: value。"""
    return cast("dict[str, Any]", value) if isinstance(value, dict) else None
