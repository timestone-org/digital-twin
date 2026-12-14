"""平台算子目录的提示词投影与候选图边界校验。"""

import json
import re
from collections import defaultdict, deque

from pydantic import BaseModel, Field, JsonValue, TypeAdapter

from ai_assistant.apps.workflow.schemas import WorkflowEdge, WorkflowGraph

_SCHEMA_MAX_DEPTH = 8
_MAX_DETAILED_OPERATORS = 8
_BASELINE_OPERATORS = (
    "ledger_source",
    "select_columns",
    "split_dataset",
    "fill_missing",
    "describe_stats",
    "linear_regression",
    "regression_metrics",
    "logistic_regression",
    "classification_metrics",
    "split_samples",
    "anomaly_distance",
    "bdm_source",
    "resample",
    "key_join",
)
_CATEGORY_SIGNALS = (
    (
        ("异常", "anomaly"),
        ("split_samples", "anomaly_model", "anomaly_distance"),
    ),
    (
        ("分类", "分类器", "classification"),
        ("logistic_regression", "classification_metrics"),
    ),
    (
        ("时序", "时间序列", "forecast", "滞后"),
        ("resample", "lag_feature", "split_dataset"),
    ),
    (("聚类", "cluster"), ("clustering_analysis", "standardize")),
    (
        ("回归", "预测", "regression"),
        ("linear_regression", "regression_metrics"),
    ),
    (("规则", "能源规则", "rule"), ("energy_rules",)),
)
_SCHEMA_FIELDS = (
    "type",
    "$ref",
    "$defs",
    "enum",
    "default",
    "const",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "items",
    "properties",
    "required",
    "oneOf",
    "anyOf",
    "maxItems",
    "minLength",
    "maxLength",
    "additionalProperties",
    "pattern",
    "minItems",
)


class OperatorPort(BaseModel):
    """具名算子端口。"""

    name: str
    contract: str
    is_required: bool


class OperatorSpec(BaseModel):
    """从平台目录消费的算子描述。"""

    code: str
    name: str
    description: str
    category: str
    inputs: list[OperatorPort]
    outputs: list[OperatorPort]
    config_schema: dict[str, JsonValue] = Field(default_factory=dict)


OPERATORS = TypeAdapter(list[OperatorSpec])


def _parameter(fields: JsonValue, depth: int = 0) -> JsonValue:
    if not isinstance(fields, dict):
        return fields
    if depth >= _SCHEMA_MAX_DEPTH:
        return {}
    return {
        key: _schema_value(key, fields[key], depth + 1)
        for key in _SCHEMA_FIELDS
        if key in fields
    }


def _schema_value(key: str, value: JsonValue, depth: int) -> JsonValue:
    if key in {"properties", "$defs"} and isinstance(value, dict):
        return {name: _parameter(one, depth) for name, one in value.items()}
    if key in {"items", "additionalProperties"}:
        return _parameter(value, depth)
    if key in {"oneOf", "anyOf"} and isinstance(value, list):
        return [_parameter(one, depth) for one in value]
    return value


def _operator_entry(spec: OperatorSpec) -> dict[str, object]:
    entry: dict[str, object] = {
        "code": spec.code,
        "name": spec.name,
        "category": spec.category,
    }
    required = spec.config_schema.get("required")
    if required:
        entry["required_config"] = required
    return entry


def _candidate_codes(
    operators: list[OperatorSpec], current: tuple[str, ...], text: str
) -> tuple[str, ...]:
    folded = text.casefold()
    names = set(re.findall(r"[a-z0-9_]+", folded))
    mentioned = (
        spec.code
        for spec in operators
        if spec.code.casefold() in names or spec.name.casefold() in folded
    )
    candidates = (
        code
        for terms, codes in _CATEGORY_SIGNALS
        if any(term in folded for term in terms)
        for code in codes
    )
    return tuple(
        dict.fromkeys(
            (
                *current,
                *mentioned,
                *candidates,
                *_BASELINE_OPERATORS,
            )
        )
    )


def _payload_size(data: object) -> int:
    return len(json.dumps(data, ensure_ascii=False, separators=(",", ":")))


def prompt_catalog(
    operators: list[OperatorSpec],
    current: tuple[str, ...],
    text: str,
    max_chars: int,
) -> list[dict[str, object]] | None:
    """展示全目录并优先补足相关算子的参数。

    Args: operators, current, text, max_chars。
    """
    specs = {spec.code: spec for spec in operators}
    entries = {spec.code: _operator_entry(spec) for spec in operators}
    result = list(entries.values())
    size = _payload_size(result)
    if size > max_chars:
        return None
    detailed_count = 0
    for code in _candidate_codes(operators, current, text):
        spec = specs.get(code)
        if spec is None:
            continue
        detailed = {
            "description": spec.description[:85],
            "inputs": [port.model_dump() for port in spec.inputs],
            "outputs": [port.model_dump() for port in spec.outputs],
            "config_schema": _parameter(spec.config_schema),
        }
        extra = _payload_size(detailed) - 1
        if size + extra > max_chars:
            continue
        entries[code].update(detailed)
        size += extra
        detailed_count += 1
        if detailed_count >= _MAX_DETAILED_OPERATORS:
            break
    return result


def graph_is_supported(
    graph: WorkflowGraph, operators: list[OperatorSpec]
) -> bool:
    """核对算子身份和图拓扑。Args: graph, operators。"""
    catalog = {one.code: one for one in operators}
    specs = {node.id: catalog.get(node.operator) for node in graph.nodes}
    if len(specs) != len(graph.nodes) or None in specs.values():
        return False
    if len({edge.id for edge in graph.edges}) != len(graph.edges):
        return False
    targets = {(edge.to_node, edge.to_port) for edge in graph.edges}
    if len(targets) != len(graph.edges):
        return False
    return all(_known_ports(edge, specs) for edge in graph.edges) and _is_dag(
        graph
    )


def _known_ports(
    edge: WorkflowEdge, specs: dict[str, OperatorSpec | None]
) -> bool:
    origin, target = specs.get(edge.from_node), specs.get(edge.to_node)
    if origin is None or target is None:
        return False
    out = next(
        (port for port in origin.outputs if port.name == edge.from_port), None
    )
    in_ = next(
        (port for port in target.inputs if port.name == edge.to_port), None
    )
    return out is not None and in_ is not None and out.contract == in_.contract


def _is_dag(graph: WorkflowGraph) -> bool:
    adjacency: dict[str, list[str]] = defaultdict(list)
    incoming = dict.fromkeys((node.id for node in graph.nodes), 0)
    for edge in graph.edges:
        adjacency[edge.from_node].append(edge.to_node)
        incoming[edge.to_node] += 1
    ready = deque(node for node, degree in incoming.items() if degree == 0)
    visited = 0
    while ready:
        source = ready.popleft()
        visited += 1
        for target in adjacency[source]:
            incoming[target] -= 1
            if incoming[target] == 0:
                ready.append(target)
    return visited == len(incoming)
