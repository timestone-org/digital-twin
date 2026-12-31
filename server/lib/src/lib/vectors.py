"""提供向量字节编解码与余弦相似度计算函数。"""

import struct
from collections.abc import Sequence
from math import sqrt

_WIDTH = 4  # 单个向量元素占用的字节数
_ORDER = "<"  # 序列化字节序标识


class VectorCorrupt(ValueError):
    """表示向量字节数据的长度不符合解码要求。"""


def encode(values: Sequence[float]) -> bytes:
    """将数值向量序列编码为字节串。

    Args: values。
    """
    return struct.pack(f"{_ORDER}{len(values)}f", *values)


def decode(raw: bytes) -> list[float]:
    """将字节串解码为数值向量列表，长度不合法时抛出异常。

    Args: raw。
    """
    if len(raw) % _WIDTH != 0:
        raise VectorCorrupt(f"{len(raw)} 字节不是 {_WIDTH} 的整数倍")
    count = len(raw) // _WIDTH
    return list(struct.unpack(f"{_ORDER}{count}f", raw))


def cosine(left: Sequence[float], right: Sequence[float]) -> float:
    """计算两条向量的余弦相似度，维数不匹配或存在零向量时返回零。

    Args: left, right。
    """
    if len(left) != len(right) or not left:
        return 0.0
    dot = sum(one * other for one, other in zip(left, right, strict=True))
    left_norm = sqrt(sum(one * one for one in left))
    right_norm = sqrt(sum(one * one for one in right))
    if left_norm == 0.0 or right_norm == 0.0:
        return 0.0
    return dot / (left_norm * right_norm)
