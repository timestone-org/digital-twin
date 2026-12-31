"""构建面向人员与外部系统的模型输入输出说明，不参与推理计算。"""

from typing import Any

from platform_server.apps.modeling.operators import (
    PredictionPostprocess,
    registry,
)
from platform_server.apps.modeling.services.input_defaults import (
    leading_input_defaults,
)
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_list,
    as_text,
    as_texts,
)

SCHEMA_FORMAT_VERSION = "1.0"  # 模型说明格式版本


def build_schema(
    *,
    entry: list[dict[str, Any]],
    steps: list[dict[str, Any]],
    target: dict[str, Any],
    task: str,
    data_period: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """构建模型输入输出说明字典。

    Args: entry, steps, target, task, data_period。
    """
    filled = (
        {} if task == "anomaly_detection" else leading_input_defaults(steps)
    )
    return {
        "format_version": SCHEMA_FORMAT_VERSION,
        "requires_timestamp": _needs_timestamp(steps),
        "data_period": data_period,
        "inputs": [_input_of(item, filled, task) for item in entry],
        "derived": _derived_of(entry, steps),
        "postprocess": _postprocess_of(steps),
        "output": {
            "key": as_text(target.get("key")),
            "label": as_text(target.get("label")) or as_text(target.get("key")),
            "unit": as_text(target.get("unit")),
            "dtype": as_text(target.get("dtype")),
            "task": task,
        },
    }


def _needs_timestamp(steps: list[dict[str, Any]]) -> bool:
    """判断推理链路是否要求调用方提供时间戳。Args: steps。"""
    return any(
        registry.get(as_text(step.get("operator"))).SERVING_NEEDS_INDEX
        for step in steps
    )


def _input_of(
    item: dict[str, Any], filled: dict[str, float], task: str
) -> dict[str, Any]:
    """生成单个入口列的对外说明。Args: item, filled, task。"""
    key = as_text(item.get("key"))
    result = {
        "key": key,
        "label": as_text(item.get("label")) or key,
        "unit": as_text(item.get("unit")),
        "dtype": as_text(item.get("dtype")),
        "is_required": key not in filled,
        "default_on_missing": filled.get(key),
        "training_stats": as_dict(item.get("stats")),
    }
    if task in {"regression", "classification"}:
        result["missing_policy"] = {
            "on_missing": "fitted_default" if key in filled else "reject",
            "on_null": "fitted_default" if key in filled else "return_null",
        }
    return result


def _derived_of(
    entry: list[dict[str, Any]], steps: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """收集管线派生出的展示列信息。Args: entry, steps。"""
    seen = {as_text(item.get("key")) for item in entry}
    derived: list[dict[str, Any]] = []
    for step in steps:
        operator = registry.get(as_text(step.get("operator")))
        for key in as_texts(step.get("produced_columns")):
            if key in seen:
                continue
            seen.add(key)
            derived.append(
                {"key": key, "by": operator.CODE, "label": operator.NAME}
            )
    return derived


def _postprocess_of(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按顺序收集预测后处理步骤的展示信息。Args: steps。"""
    described: list[dict[str, Any]] = []
    for step in steps:
        operator = registry.get(as_text(step.get("operator")))
        if issubclass(operator, PredictionPostprocess):
            described.append(
                {
                    "operator": operator.CODE,
                    "label": operator.NAME,
                    "config": as_dict(step.get("config")),
                }
            )
    return described


def entry_keys_of(signature: dict[str, Any], fallback: list[str]) -> list[str]:
    """提取调用方需要按序提供的入口列名。Args: signature, fallback。"""
    inputs = as_list(signature.get("inputs"))
    if not inputs:
        return list(fallback)
    return [as_text(as_dict(item).get("key")) for item in inputs]
