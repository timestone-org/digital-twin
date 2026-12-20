"""组装按点位标识合并的实时推送条目。"""

import math
import uuid
from collections.abc import Iterable, Mapping, Sequence
from typing import Any, cast

from lib.logging import get_logger
from platform_server.apps.collect.services.snapshot_source import PointReading

_logger = get_logger("platform.collect.frames")

POINT_STATE_OK = "ok"  # 点位正常状态
POINT_STATE_ERROR = "error"  # 点位错误状态
POINT_STATE_STALE = "stale"  # 点位陈旧状态
POINT_STATES: tuple[str, ...] = (  # 点位条目状态集合
    POINT_STATE_ERROR,
    POINT_STATE_OK,
    POINT_STATE_STALE,
)

KEY_NODE = "nodeKey"  # 点位标识字段名
KEY_STATE = "state"  # 点位状态字段名
KEY_VALUE = "value"  # 点位读数字段名
KEY_TIMESTAMP_MS = "timestampMs"  # 采样时间戳字段名
KEY_QUALITY = "quality"  # 数据质量字段名
KEY_ERROR = "errorMessage"  # 错误说明字段名

MISSING_REASON = "点位暂无快照值，采集侧还没上报过它"  # 缺少快照原因
UNAVAILABLE_REASON = "点位快照暂时读不到"  # 快照读取失败原因
NON_FINITE_REASON = "点位读数不是有限数，无法展示"  # 非有限读数原因
STALE_REASON = "采集数据源未确认在线，显示最后读数"  # 数据源离线陈旧原因
PREVIOUS_OWNER_REASON = "当前采集副本尚未上报，显示最后读数"  # 副本未上报原因

Item = dict[str, Any]


def build_items(
    node_keys: Sequence[str],
    readings: Mapping[str, PointReading],
    online_sources: frozenset[uuid.UUID],
) -> list[Item]:
    """按点位清单顺序组装实时推送条目。

    Args: node_keys, readings, online_sources。
    """
    online = {str(source_id) for source_id in online_sources}
    return [
        _item_of(
            node_key,
            readings.get(node_key),
            is_online=node_key.partition(":")[0] in online,
        )
        for node_key in node_keys
    ]


def error_items(node_keys: Iterable[str], *, reason: str) -> list[Item]:
    """将指定点位批量组装为错误条目。Args: node_keys, reason。"""
    return [_error_item(node_key, reason=reason) for node_key in node_keys]


def changed_items(
    items: Sequence[Item], sent: Mapping[str, Item]
) -> list[Item]:
    """筛选与上次已推送内容不同的条目。Args: items, sent。"""
    return [item for item in items if sent.get(_node_key_of(item)) != item]


def warn_non_finite(fresh: Iterable[Item], *, topic: str) -> None:
    """记录新变化条目中的非有限读数告警。Args: fresh, topic。"""
    points = sum(item.get(KEY_ERROR) == NON_FINITE_REASON for item in fresh)
    if points:
        _logger.warning(
            "point_value_non_finite",
            "点位读数不是有限数，按取不到推送",
            topic=topic,
            points=points,
        )


def shards(items: Sequence[Item], size: int) -> list[list[Item]]:
    """按上限将条目列表切分为多个分片。Args: items, size。"""
    return [
        list(items[start : start + size])
        for start in range(0, len(items), size)
    ]


def index_by_node_key(items: Iterable[Item]) -> dict[str, Item]:
    """按点位标识建立条目映射。Args: items。"""
    return {_node_key_of(item): item for item in items}


def _item_of(
    node_key: str, reading: PointReading | None, *, is_online: bool
) -> Item:
    """将单个点位读数组装为推送条目。Args: node_key, reading, is_online。"""
    if reading is None:
        return _error_item(node_key, reason=MISSING_REASON)
    if not _is_finite(reading.value):
        return _error_item(node_key, reason=NON_FINITE_REASON)
    is_current = is_online and reading.is_current
    item = {
        KEY_NODE: node_key,
        KEY_STATE: POINT_STATE_OK if is_current else POINT_STATE_STALE,
        KEY_VALUE: reading.value,
        KEY_TIMESTAMP_MS: reading.timestamp_ms,
        KEY_QUALITY: reading.quality,
    }
    if not is_current:
        item[KEY_ERROR] = PREVIOUS_OWNER_REASON if is_online else STALE_REASON
    return item


def _is_finite(value: object) -> bool:
    """递归检查读数中是否不包含 NaN 或无穷大。Args: value。"""
    if isinstance(value, float):
        return math.isfinite(value)
    if isinstance(value, list):
        return all(_is_finite(part) for part in cast("list[object]", value))
    if isinstance(value, dict):
        parts = cast("dict[str, object]", value).values()
        return all(_is_finite(part) for part in parts)
    return True


def _error_item(node_key: str, *, reason: str) -> Item:
    """构造单个点位的错误状态条目。Args: node_key, reason。"""
    return {
        KEY_NODE: node_key,
        KEY_STATE: POINT_STATE_ERROR,
        KEY_ERROR: reason,
    }


def _node_key_of(item: Mapping[str, Any]) -> str:
    """提取条目中的点位标识字段。Args: item。"""
    node_key = item.get(KEY_NODE)
    return node_key if isinstance(node_key, str) else ""
