"""从推理链头部冻结的填充步骤推导模型入口缺省规则。"""

import math
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass

from pydantic import ValidationError

from platform_server.apps.modeling.operators import FillMissing, registry
from platform_server.apps.modeling.operators.preprocess import (
    FillMissingConfig,
    FillStrategy,
)
from platform_server.apps.modeling.operators.transforms import (
    ReplaceValues,
    ReplaceValuesConfig,
)
from platform_server.apps.modeling.services.jsonshape import as_dict, as_text


@dataclass(frozen=True)
class FrozenInputDefault:
    """入口列实际采用的缺省值及其填充策略。"""

    value: float
    strategy: FillStrategy | None


def leading_input_defaults(
    steps: Sequence[Mapping[str, object]],
) -> dict[str, float]:
    """提取推理链头部连续填充步骤的有效缺省值映射。Args: steps。"""
    defaults: dict[str, float] = {}
    for key, value, _ in _leading_defaults(steps):
        defaults.setdefault(key, value)
    return defaults


def leading_frozen_defaults(
    steps: Sequence[Mapping[str, object]],
) -> dict[str, FrozenInputDefault]:
    """提取推理链头部连续填充步骤的缺省值与策略映射。Args: steps。"""
    defaults: dict[str, FrozenInputDefault] = {}
    for key, value, step in _leading_defaults(steps):
        if key not in defaults:
            defaults[key] = FrozenInputDefault(value, _strategy_of(step, value))
    return defaults


def _leading_defaults(
    steps: Sequence[Mapping[str, object]],
) -> Iterator[tuple[str, float, Mapping[str, object]]]:
    """按顺序产出推理链头部有效的填充缺省项。Args: steps。"""
    for step in steps:
        if not _is_leading_missing_filler(step):
            break
        for key, value in as_dict(step.get("fitted")).items():
            if _is_finite_number(value):
                yield key, float(value), step


def _is_finite_number(value: object) -> bool:
    """判断给定值是否为非布尔有限数值。Args: value。"""
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def _is_leading_missing_filler(step: Mapping[str, object]) -> bool:
    """判断步骤是否属于推理链头部可提供缺省值的缺失填充算子。Args: step。"""
    operator = as_text(step.get("operator"))
    if registry.get(operator).FILLS_MISSING:
        return True
    if operator != ReplaceValues.CODE:
        return False
    config = step.get("config")
    if not isinstance(config, Mapping):
        return False
    try:
        parsed = ReplaceValuesConfig.model_validate(config)
    except ValidationError:
        return False
    if not parsed.should_include_missing:
        return False
    fitted = as_dict(step.get("fitted"))
    return bool(fitted) and all(
        _is_finite_number(value) for value in fitted.values()
    )


def _strategy_of(
    step: Mapping[str, object], value: float
) -> FillStrategy | None:
    """校验并返回填充步骤对应的策略类型。Args: step, value。"""
    operator = step.get("operator")
    raw_config = step.get("config")
    if not isinstance(raw_config, dict):
        return None
    config = as_dict(raw_config)
    if operator == FillMissing.CODE:
        return _fill_missing_strategy(config, value)
    if operator == ReplaceValues.CODE:
        return _replace_values_strategy(config, value)
    return None


def _fill_missing_strategy(
    config: Mapping[str, object], value: float
) -> FillStrategy | None:
    """校验 FillMissing 配置并返回其填充策略。Args: config, value。"""
    try:
        parsed = FillMissingConfig.model_validate(config)
    except ValidationError:
        return None
    if parsed.strategy == "constant" and parsed.value != value:
        return None
    return parsed.strategy


def _replace_values_strategy(
    config: Mapping[str, object], value: float
) -> FillStrategy | None:
    """校验 ReplaceValues 空值填充配置并返回常量策略。Args: config, value。"""
    try:
        parsed = ReplaceValuesConfig.model_validate(config)
    except ValidationError:
        return None
    if not parsed.should_include_missing or parsed.replacement != value:
        return None
    return "constant"
