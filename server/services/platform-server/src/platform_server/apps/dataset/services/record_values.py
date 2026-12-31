"""提供台账记录输入值的类型归一、校验与字段分派能力。"""

import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from lib.errors.base import FieldError
from lib.utils.timeutils import format_rfc3339, utcnow
from platform_server.apps.dataset.errors import DatasetRecordInvalid
from platform_server.apps.dataset.models import DatasetColumn
from platform_server.apps.dataset.services.effective import (
    OVERRIDE_VALUE_KEY,
    apply_overrides,
)

_TRUE_WORDS = frozenset({"true", "1", "yes", "on", "是"})  # 布尔真值词表
_FALSE_WORDS = frozenset({"false", "0", "no", "off", "否"})  # 布尔假值词表


@dataclass(frozen=True)
class Actor:
    """执行记录写入或人工修正的操作人标识。"""

    user_id: str | None = None
    name: str | None = None


@dataclass(frozen=True)
class SanitizedValues:
    """输入值清洗分派后的录入值、修正项与变更列集合。"""

    values: dict[str, Any] = field(default_factory=dict[str, Any])
    overrides: dict[str, Any] = field(default_factory=dict[str, Any])
    cleared: frozenset[str] = frozenset()
    submitted: frozenset[str] = frozenset()

    @property
    def effective(self) -> dict[str, Any]:
        """计算合并人工修正后的当前行生效值。"""
        return apply_overrides(self.values, self.overrides)


def sanitize(
    raw: dict[str, Any],
    columns: Sequence[DatasetColumn],
    *,
    actor: Actor,
    reason: str | None = None,
) -> SanitizedValues:
    """按列来源将输入字典清洗并分派为录入值与人工修正项。

    Args: raw, columns, actor, reason。
    """
    values, submitted = _entered(raw, columns)
    overrides, cleared = _corrected(raw, columns, actor=actor, reason=reason)
    return SanitizedValues(
        values=values,
        overrides=overrides,
        cleared=frozenset(cleared),
        submitted=frozenset(submitted),
    )


def make_override(
    value: Any, *, actor: Actor, reason: str | None, at: datetime
) -> dict[str, Any]:
    """构造带操作人与时间元数据的人工修正条目。

    Args: value, actor, reason, at。
    """
    entry: dict[str, Any] = {
        OVERRIDE_VALUE_KEY: value,
        "by": actor.user_id,
        "by_name": actor.name,
        "at": format_rfc3339(at),
    }
    if reason:
        entry["reason"] = reason
    return entry


def merge_values(
    existing: dict[str, Any] | None, sanitized: SanitizedValues
) -> dict[str, Any]:
    """将本次显式提交的录入列合并至已有原值中。

    Args: existing, sanitized。
    """
    merged = dict(existing or {})
    for key in sanitized.submitted:
        merged[key] = sanitized.values.get(key)
    return merged


def merge_overrides(
    existing: dict[str, Any] | None, sanitized: SanitizedValues
) -> dict[str, Any]:
    """合并已有修正项与本次新增或撤销的修正项。

    Args: existing, sanitized。
    """
    merged = {
        key: entry
        for key, entry in (existing or {}).items()
        if key not in sanitized.cleared
    }
    merged.update(sanitized.overrides)
    return merged


def coerce(value: Any, column: DatasetColumn) -> Any:
    """按列定义的数据类型转换单个输入值。

    Args: value, column。
    """
    if value is None:
        return None
    if isinstance(value, str) and not value.strip():
        return None
    if column.data_type == "number":
        return _as_number(value, column)
    if column.data_type == "bool":
        return _as_bool(value, column)
    return str(value)


def rejected(column_key: str, message: str) -> DatasetRecordInvalid:
    """构造绑定到指定列的输入值校验异常。

    Args: column_key, message。
    """
    return DatasetRecordInvalid(
        message,
        details=(
            FieldError(
                field=f"values[{column_key}]",
                code="invalid_value",
                message=message,
            ),
        ),
    )


def _entered(
    raw: dict[str, Any], columns: Sequence[DatasetColumn]
) -> tuple[dict[str, Any], list[str]]:
    """提取人工录入列取值并记录本次显式提交的列名。

    Args: raw, columns。
    """
    values: dict[str, Any] = {}
    submitted: list[str] = []
    for column in columns:
        if column.source != "manual":
            continue
        if column.key in raw:
            values[column.key] = coerce(raw[column.key], column)
            submitted.append(column.key)
        elif column.default_value is not None:
            values[column.key] = coerce(column.default_value, column)
        else:
            values[column.key] = None
    return values, submitted


def _corrected(
    raw: dict[str, Any],
    columns: Sequence[DatasetColumn],
    *,
    actor: Actor,
    reason: str | None,
) -> tuple[dict[str, Any], list[str]]:
    """提取点位汇总列的人工修正条目与待撤销列名。

    Args: raw, columns, actor, reason。
    """
    moment = utcnow()
    overrides: dict[str, Any] = {}
    cleared: list[str] = []
    for column in columns:
        if column.source != "point" or column.key not in raw:
            continue
        value = coerce(raw[column.key], column)
        if value is None:
            cleared.append(column.key)
            continue
        overrides[column.key] = make_override(
            value, actor=actor, reason=reason, at=moment
        )
    return overrides, cleared


def require_filled(
    values: dict[str, Any], columns: Sequence[DatasetColumn]
) -> None:
    """校验全部必填人工录入列均已提供非空值。

    Args: values, columns。
    """
    missing = [
        column
        for column in columns
        if column.source == "manual"
        and column.is_required
        and values.get(column.key) is None
    ]
    if not missing:
        return
    names = "、".join(column.name for column in missing)
    raise DatasetRecordInvalid(
        f"必填列未填写：{names}",
        details=tuple(
            FieldError(
                field=f"values[{column.key}]",
                code="value_required",
                message=f"「{column.name}」是必填列",
            )
            for column in missing
        ),
    )


def _as_number(value: Any, column: DatasetColumn) -> float:
    """将输入值转换为有限浮点数并校验范围。

    Args: value, column。
    """
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise rejected(
            column.key, f"列「{column.name}」需要数字，收到 {value!r}"
        ) from error
    except OverflowError as error:
        raise rejected(
            column.key, f"列「{column.name}」的数值超出可表示范围"
        ) from error
    if math.isnan(number) or math.isinf(number):
        raise rejected(column.key, f"列「{column.name}」的数值超出可表示范围")
    return number


def _as_bool(value: Any, column: DatasetColumn) -> bool:
    """将输入值转换为布尔值，无法解析时抛出校验异常。

    Args: value, column。
    """
    parsed = parse_boolean(value)
    if parsed is not None:
        return parsed
    raise rejected(column.key, f"列「{column.name}」需要布尔值，收到 {value!r}")


def parse_boolean(value: object) -> bool | None:
    """按布尔列输入约定解析值，无法识别时返回空。

    Args: value。
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, int | float):
        return value != 0
    text = str(value).strip().lower()
    if text in _TRUE_WORDS:
        return True
    return False if text in _FALSE_WORDS else None
