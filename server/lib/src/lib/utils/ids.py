"""提供按时间前缀有序的唯一标识及基于内容寻址的确定性标识生成函数。"""

import os
import time
import uuid

_VERSION_7 = 0x7000  # 版本号字段掩码
_VARIANT_RFC4122 = 0x8000  # 变体标识字段掩码
_MS_MASK = 0xFFFFFFFFFFFF  # 毫秒时间戳字段掩码
_RAND_A_MASK = 0x0FFF  # 随机分段一掩码
_RAND_B_MASK = 0x3FFFFFFFFFFFFFFF  # 随机分段二掩码


def uuid7(*, now_ms: int | None = None) -> uuid.UUID:
    """生成按时间前缀有序的唯一标识。

    Args: now_ms（可选的毫秒时间戳）。
    """
    timestamp = time.time_ns() // 1_000_000 if now_ms is None else now_ms
    entropy = int.from_bytes(os.urandom(10), "big")
    rand_a = (entropy >> 62) & _RAND_A_MASK
    rand_b = entropy & _RAND_B_MASK
    value = (
        ((timestamp & _MS_MASK) << 80)
        | ((_VERSION_7 | rand_a) << 64)
        | (_VARIANT_RFC4122 << 48)
        | rand_b
    )
    return uuid.UUID(int=value)


def uuid5_of(namespace: uuid.UUID, *parts: str) -> uuid.UUID:
    """基于命名空间与输入片段生成确定性内容寻址标识。

    Args: namespace, parts。
    """
    return uuid.uuid5(namespace, "\x1f".join(parts))
