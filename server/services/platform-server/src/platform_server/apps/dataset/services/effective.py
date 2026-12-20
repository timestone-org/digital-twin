"""提供台账记录单元格生效值的统一计算口径（docs/DATASET_DESIGN.md D4）。"""

from typing import Any, cast

from platform_server.apps.dataset.formula import RowSnapshot
from platform_server.apps.dataset.models import DatasetRecord

OVERRIDE_VALUE_KEY = "v"  # 修正记录中的值字段键


def apply_overrides(
    values: dict[str, Any] | None, overrides: dict[str, Any] | None
) -> dict[str, Any]:
    """将人工修正值叠加到原始值上。

    Args: values, overrides。
    """
    merged = dict(values or {})
    if not isinstance(overrides, dict):
        return merged
    for key, entry in overrides.items():
        found = _override_value(entry)
        if found is not None:
            merged[key] = found
    return merged


def _override_value(entry: Any) -> Any:
    """提取单条修正记录中的生效修正值。

    Args: entry。
    """
    if not isinstance(entry, dict):
        return None
    return cast("dict[str, Any]", entry).get(OVERRIDE_VALUE_KEY)


def effective_values(record: DatasetRecord) -> dict[str, Any]:
    """计算台账记录的生效原始值。

    Args: record。
    """
    return apply_overrides(record.values_json, record.overrides_json)


def effective_merged(record: DatasetRecord) -> dict[str, Any]:
    """计算台账记录的完整生效值。

    Args: record。
    """
    return merge_effective(
        record.values_json, record.overrides_json, record.computed_json
    )


def merge_effective(
    values: dict[str, Any] | None,
    overrides: dict[str, Any] | None,
    computed: dict[str, Any] | None,
) -> dict[str, Any]:
    """合并原始值、人工修正值与公式计算值。

    Args: values, overrides, computed。
    """
    return {**apply_overrides(values, overrides), **(computed or {})}


def to_snapshot(record: DatasetRecord) -> RowSnapshot:
    """将台账记录转换为公式求值快照。

    Args: record。
    """
    return RowSnapshot(ts=record.ts, values=effective_merged(record))
