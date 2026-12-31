"""组装台账标量最新值与台账变更通知的实时推送条目。"""

import uuid
from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime
from typing import Any

from lib.utils.timeutils import format_rfc3339
from platform_server.apps.dataset.services.record_read import LatestByCode

KIND_DATASET = "dataset"  # 台账标量最新值条目类别
KIND_DATASET_CHANGED = "dataset_changed"  # 台账变更事件条目类别

KEY_KIND = "kind"  # 条目类别字段名
KEY_DATASET = "datasetKey"  # 台账列绑定键字段名
KEY_TABLE_CODE = "tableCode"  # 台账编码字段名
KEY_TABLE_ID = "tableId"  # 台账标识字段名
KEY_STATE = "state"  # 条目状态字段名
KEY_VALUE = "value"  # 标量读数字段名
KEY_TIMESTAMP_MS = "timestampMs"  # 采样毫秒时间戳字段名
KEY_STALE_AT_MS = "staleAtMs"  # 陈旧截止毫秒时间戳字段名
KEY_ERROR = "errorMessage"  # 错误提示字段名
KEY_TS = "ts"  # 变更时刻 RFC3339 字段名

DATASET_STATE_OK = "ok"  # 台账标量正常状态
DATASET_STATE_ERROR = "error"  # 台账标量错误状态
DATASET_KEY_PARTS = 3  # 台账列身份分段数
DATASET_PREFIX = "ds"  # 台账列身份前缀
REFRESH_TOLERANCE_MS = 60_000  # 聚合桶过期容差毫秒数
UNAVAILABLE_REASON = "台账绑定暂不可用"  # 台账绑定缺失或不可用提示

Item = dict[str, Any]


def parse_dataset_key(dataset_key: str) -> tuple[str, str] | None:
    """将台账列身份键解析为台账编码与列标识。Args: dataset_key。"""
    parts = dataset_key.split(":")
    if (
        len(parts) != DATASET_KEY_PARTS
        or parts[0] != DATASET_PREFIX
        or not parts[1]
        or not parts[2]
    ):
        return None
    return parts[1], parts[2]


def table_codes_of(dataset_keys: Iterable[str]) -> frozenset[str]:
    """从台账列身份键集合提取去重后的台账编码集合。Args: dataset_keys。"""
    codes: set[str] = set()
    for dataset_key in dataset_keys:
        parsed = parse_dataset_key(dataset_key)
        if parsed is not None:
            codes.add(parsed[0])
    return frozenset(codes)


def build_dataset_items(
    dataset_keys: Sequence[str],
    latest_by_code: Mapping[str, LatestByCode],
) -> list[Item]:
    """按绑定键顺序组装台账标量实时推送条目。

    Args: dataset_keys, latest_by_code。
    """
    return [
        _item_of(dataset_key, latest_by_code) for dataset_key in dataset_keys
    ]


def build_dataset_change_item(
    table_code: str,
    *,
    table_id: uuid.UUID | None = None,
    ts: datetime | None = None,
) -> Item:
    """构造单张台账数据已变更的轻量通知条目。

    Args: table_code, table_id, ts。
    """
    item: Item = {
        KEY_KIND: KIND_DATASET_CHANGED,
        KEY_TABLE_CODE: table_code,
        KEY_TS: None if ts is None else format_rfc3339(ts),
    }
    if table_id is not None:
        item[KEY_TABLE_ID] = str(table_id)
    return item


def changed_dataset_items(
    items: Sequence[Item], sent: Mapping[str, Item]
) -> list[Item]:
    """筛选与上次已发送快照存在差异的台账标量条目。Args: items, sent。"""
    return [item for item in items if sent.get(_dataset_key_of(item)) != item]


def index_by_dataset_key(items: Iterable[Item]) -> dict[str, Item]:
    """按台账列身份键索引台账标量条目。Args: items。"""
    return {key: item for item in items if (key := _dataset_key_of(item))}


def _item_of(
    dataset_key: str, latest_by_code: Mapping[str, LatestByCode]
) -> Item:
    """将单个台账绑定键投影为推送条目。Args: dataset_key, latest_by_code。"""
    parsed = parse_dataset_key(dataset_key)
    if parsed is None:
        return _error_item(
            dataset_key, table_code="", reason=UNAVAILABLE_REASON
        )
    code, column = parsed
    latest = latest_by_code.get(code)
    if latest is None or column not in latest.column_keys:
        return _error_item(
            dataset_key, table_code=code, reason=UNAVAILABLE_REASON
        )
    if latest.ts is None:
        return {
            KEY_KIND: KIND_DATASET,
            KEY_DATASET: dataset_key,
            KEY_TABLE_CODE: code,
            KEY_STATE: DATASET_STATE_OK,
            KEY_VALUE: None,
            KEY_TIMESTAMP_MS: None,
            KEY_STALE_AT_MS: None,
        }
    timestamp_ms = int(latest.ts.timestamp() * 1000)
    return {
        KEY_KIND: KIND_DATASET,
        KEY_DATASET: dataset_key,
        KEY_TABLE_CODE: code,
        KEY_STATE: DATASET_STATE_OK,
        KEY_VALUE: latest.values.get(column),
        KEY_TIMESTAMP_MS: timestamp_ms,
        KEY_STALE_AT_MS: _stale_at_ms(latest, timestamp_ms),
    }


def _stale_at_ms(latest: LatestByCode, timestamp_ms: int) -> int | None:
    """计算聚合台账最新值的陈旧判定毫秒时间戳。

    Args: latest, timestamp_ms。
    """
    if latest.collect_mode != "aggregate":
        return None
    if not latest.is_enabled:
        return 0
    return timestamp_ms + latest.collect_interval_ms * 2 + REFRESH_TOLERANCE_MS


def _error_item(dataset_key: str, *, table_code: str, reason: str) -> Item:
    """构造台账标量错误条目。Args: dataset_key, table_code, reason。"""
    return {
        KEY_KIND: KIND_DATASET,
        KEY_DATASET: dataset_key,
        KEY_TABLE_CODE: table_code,
        KEY_STATE: DATASET_STATE_ERROR,
        KEY_ERROR: reason,
    }


def _dataset_key_of(item: Mapping[str, Any]) -> str:
    """提取台账标量条目中的绑定键。Args: item。"""
    key = item.get(KEY_DATASET)
    return key if isinstance(key, str) else ""
