"""点位历史的结构契约与值编解码，供采集写侧与平台读侧共同引用。

仅导出纯函数与常量，约束见 ADR-0004。
"""

from timeseries.node_key import (
    SEPARATOR,
    InvalidNodeKey,
    compose_node_key,
    split_node_key,
)
from timeseries.quality import (
    FALLBACK_QUALITY,
    QUALITIES,
    Quality,
    normalize_quality,
)
from timeseries.schema import (
    CHUNK_INTERVAL,
    HISTORY_COLUMNS,
    HISTORY_SCHEMA,
    HISTORY_TABLE,
    PRIMARY_KEY_COLUMNS,
    SEGMENT_BY,
    TIME_COLUMN,
)
from timeseries.tdengine import (
    DATASET_SUBTABLE_PREFIX,
    POINT_SUBTABLE_PREFIX,
    TDENGINE_DATASET_PAYLOAD_MAX_BYTES,
    TDENGINE_DATASET_RECORDS_STABLE,
    TDENGINE_POINT_HISTORY_STABLE,
    TDENGINE_VALUE_TEXT_MAX_BYTES,
    dataset_subtable_name,
    point_subtable_name,
)
from timeseries.value import read_value, split_value

__all__ = [
    "CHUNK_INTERVAL",
    "DATASET_SUBTABLE_PREFIX",
    "FALLBACK_QUALITY",
    "HISTORY_COLUMNS",
    "HISTORY_SCHEMA",
    "HISTORY_TABLE",
    "POINT_SUBTABLE_PREFIX",
    "PRIMARY_KEY_COLUMNS",
    "QUALITIES",
    "SEGMENT_BY",
    "SEPARATOR",
    "TDENGINE_DATASET_PAYLOAD_MAX_BYTES",
    "TDENGINE_DATASET_RECORDS_STABLE",
    "TDENGINE_POINT_HISTORY_STABLE",
    "TDENGINE_VALUE_TEXT_MAX_BYTES",
    "TIME_COLUMN",
    "InvalidNodeKey",
    "Quality",
    "compose_node_key",
    "dataset_subtable_name",
    "normalize_quality",
    "point_subtable_name",
    "read_value",
    "split_node_key",
    "split_value",
]
