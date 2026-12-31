"""平台算子目录的提示词投影与候选图边界校验。"""

import json
import re
from collections import defaultdict, deque

from pydantic import BaseModel, Field, JsonValue, TypeAdapter

from ai_assistant.apps.workflow.schemas import WorkflowEdge, WorkflowGraph

_SCHEMA_MAX_DEPTH = 8  # 配置架构最大递归深度
_MAX_DETAILED_OPERATORS = 16  # 展开详情的最大算子数
_MAX_SCHEMA_DESCRIPTION_CHARS = 220  # 架构描述最大字符数
_BASELINE_OPERATORS = (  # 基础候选算子编码列表
    "ledger_source",
    "select_columns",
    "split_dataset",
    "fill_missing",
    "describe_stats",
    "regression_model",
    "regression_metrics",
    "classification_model",
    "classification_metrics",
    "split_samples",
    "anomaly_model",
    "linear_regression",
    "logistic_regression",
    "anomaly_distance",
    "bdm_source",
    "resample",
    "key_join",
)
_CATEGORY_SIGNALS = (  # 类别关键词与关联算子映射
    (
        (
            "异常",
            "anomaly",
            "孤立森林",
            "isolation",
            "lof",
            "ocsvm",
            "elliptic",
        ),
        ("split_samples", "anomaly_model", "anomaly_distance"),
    ),
    (
        (
            "分类",
            "分类器",
            "classification",
            "二分类",
            "多分类",
            "svc",
            "混淆矩阵",
            "roc",
            "auc",
        ),
        (
            "split_dataset",
            "classification_model",
            "classification_metrics",
            "logistic_regression",
        ),
    ),
    (
        (
            "回归",
            "预测",
            "regression",
            "svr",
            "岭回归",
            "ridge",
            "lasso",
            "残差",
            "mae",
            "rmse",
            "r2",
        ),
        (
            "split_dataset",
            "regression_model",
            "regression_metrics",
            "residual_analysis",
            "linear_regression",
        ),
    ),
    (
        (
            "xgboost",
            "lightgbm",
            "catboost",
            "随机森林",
            "random forest",
            "梯度提升",
            "gbdt",
            "决策树",
            "神经网络",
            "mlp",
            "knn",
        ),
        ("regression_model", "classification_model", "split_dataset"),
    ),
    (
        (
            "时序",
            "时间序列",
            "forecast",
            "滞后",
            "滚动",
            "差分",
            "重采样",
            "周期",
        ),
        (
            "resample",
            "lag_feature",
            "rolling_feature",
            "time_feature",
            "cyclic_time",
            "split_dataset",
        ),
    ),
    (
        ("聚类", "分群", "cluster", "kmeans", "dbscan", "gmm", "轮廓系数"),
        ("clustering_analysis", "standardize", "pca"),
    ),
    (("交叉验证", "cross_validate", "k折", "kfold"), ("cross_validate",)),
    (("特征重要性", "重要性", "importance"), ("feature_importance",)),
    (
        ("相关性", "相关系数", "共线性", "热力图", "correlation"),
        ("correlation", "describe_stats"),
    ),
    (
        ("后处理", "限幅", "取整", "达标归零", "clamp", "round"),
        (
            "clamp_prediction",
            "round_prediction",
            "replace_prediction",
            "hvac_compliance_zero",
        ),
    ),
    (("独热", "onehot", "编码"), ("one_hot",)),
    (("降维", "主成分"), ("pca", "standardize")),
    (("特征筛选", "选特征", "特征选择"), ("select_feature",)),
    (("缺失", "空值", "填充"), ("fill_missing", "drop_missing")),
    (
        ("关联", "对齐", "join", "合并"),
        ("key_join", "ledger_join", "concat_rows"),
    ),
    (("规则", "能源规则", "rule", "能耗", "达标"), ("energy_rules",)),
)
_SCHEMA_FIELDS = (  # 基础配置架构字段白名单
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
_COMPACT_SCHEMA_FIELDS = (*_SCHEMA_FIELDS, "x-dt-visible-when")  # 精简架构字段
# 完整配置架构字段
_RICH_SCHEMA_FIELDS = (*_COMPACT_SCHEMA_FIELDS, "title", "description")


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
    fit_required: bool | None = None
    serving_enabled: bool | None = None
    serving_window_required: bool | None = None
    serving_channel: str | None = None


OPERATORS = TypeAdapter(list[OperatorSpec])  # 算子列表校验器


def _parameter(
    fields: JsonValue,
    depth: int = 0,
    allowed: tuple[str, ...] = _RICH_SCHEMA_FIELDS,
) -> JsonValue:
    """裁剪配置架构字段并限制层级。Args: fields, depth, allowed。"""
    if not isinstance(fields, dict):
        return fields
    if depth >= _SCHEMA_MAX_DEPTH:
        return {}
    return {
        key: _schema_value(key, fields[key], depth + 1, allowed)
        for key in allowed
        if key in fields
    }


def _schema_value(
    key: str, value: JsonValue, depth: int, allowed: tuple[str, ...]
) -> JsonValue:
    """处理单个配置架构字段值。Args: key, value, depth, allowed。"""
    if key in {"properties", "$defs"} and isinstance(value, dict):
        return {
            name: _parameter(one, depth, allowed) for name, one in value.items()
        }
    if key in {"items", "additionalProperties"}:
        return _parameter(value, depth, allowed)
    if key in {"oneOf", "anyOf"} and isinstance(value, list):
        return [_parameter(one, depth, allowed) for one in value]
    if key == "description" and isinstance(value, str):
        return value[:_MAX_SCHEMA_DESCRIPTION_CHARS]
    return value


def _operator_entry(spec: OperatorSpec) -> dict[str, object]:
    """构造算子摘要条目。Args: spec。"""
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
    """按优先级汇总候选算子编码。Args: operators, current, text。"""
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
                *mentioned,
                *candidates,
                *current,
                *_BASELINE_OPERATORS,
            )
        )
    )


def _payload_size(data: object) -> int:
    """计算目录载荷的字符长度。Args: data。"""
    return len(json.dumps(data, ensure_ascii=False, separators=(",", ":")))


def _detailed_entry(
    spec: OperatorSpec, allowed: tuple[str, ...]
) -> dict[str, object]:
    """构造算子详情补充内容。Args: spec, allowed。"""
    flags = {
        key: value
        for key, value in (
            ("fit_required", spec.fit_required),
            ("serving_enabled", spec.serving_enabled),
            ("serving_window_required", spec.serving_window_required),
        )
        if value is not None
    }
    return {
        "description": spec.description[:85],
        "inputs": [port.model_dump() for port in spec.inputs],
        "outputs": [port.model_dump() for port in spec.outputs],
        "config_schema": _parameter(spec.config_schema, allowed=allowed),
        **flags,
    }


def _fit_detailed(
    spec: OperatorSpec, remaining: int
) -> tuple[dict[str, object], int] | None:
    """在预算内选择可容纳的算子详情。Args: spec, remaining。"""
    for allowed in (
        _RICH_SCHEMA_FIELDS,
        _COMPACT_SCHEMA_FIELDS,
        _SCHEMA_FIELDS,
    ):
        detailed = _detailed_entry(spec, allowed)
        extra = _payload_size(detailed) - 1
        if extra <= remaining:
            return detailed, extra
    return None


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
        fitted = _fit_detailed(spec, max_chars - size)
        if fitted is None:
            continue
        detailed, extra = fitted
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
    """校验边的两端端口存在且契约一致。Args: edge, specs。"""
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
    """检查工作流图是否存在环路。Args: graph。"""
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
