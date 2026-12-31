"""提供 TDengine 超级表名、子表确定性命名函数与字段容量上限常量。"""

from __future__ import annotations

import hashlib
from uuid import UUID

from timeseries.node_key import compose_node_key

TDENGINE_POINT_HISTORY_STABLE = "collect_point_history"  # 采集点位历史超级表名
TDENGINE_DATASET_RECORDS_STABLE = "platform_dataset_records"  # 台账记录超级表名
POINT_SUBTABLE_PREFIX = "cph_"  # 点位历史子表名前缀
DATASET_SUBTABLE_PREFIX = "pdr_"  # 台账时序记录子表名前缀
TDENGINE_VALUE_TEXT_MAX_BYTES = 65_000  # 点位历史文本列最大字节上限
TDENGINE_DATASET_PAYLOAD_MAX_BYTES = 64_000  # 台账单行序列化载荷最大字节上限
_SUBTABLE_HASH_HEX_LENGTH = 32  # 点位子表哈希截断十六进制长度


def point_subtable_name(source_id: UUID, point_code: str) -> str:
    """生成大小写敏感、确定性的点位历史子表名。

    Args: source_id, point_code。
    """
    canonical = compose_node_key(source_id, point_code).encode("utf-8")
    digest = hashlib.sha256(canonical).hexdigest()[:_SUBTABLE_HASH_HEX_LENGTH]
    return f"{POINT_SUBTABLE_PREFIX}{digest}"


def dataset_subtable_name(table_id: UUID) -> str:
    """生成与台账标识一一对应的无碰撞台账记录子表名。

    Args: table_id。
    """
    return f"{DATASET_SUBTABLE_PREFIX}{table_id.hex}"
