"""按算子和具名输出声明可观察的运行结果。"""

from platform_server.apps.modeling.protocols import ModelTask, ObservationKind

TIME_SOURCES = frozenset(  # 带时间轴的数据源与特征算子
    {
        "ledger_source",
        "bdm_source",
        "resample",
        "lag_feature",
        "rolling_feature",
    }
)
# 回归评估算子
REGRESSION_EVALUATORS = frozenset({"regression_metrics", "residual_analysis"})


def observation_ports(
    code: str,
    category: str,
    *,
    model_task: ModelTask | None = None,
    has_split_plan: bool = False,
) -> dict[str, list[ObservationKind]]:
    """读取一种算子的端口观察目录。

    Args: code, category, model_task, has_split_plan。
    """
    if has_split_plan:
        return {
            port: ["missing_rate", "time_series"] for port in ("train", "test")
        }
    if code in TIME_SOURCES:
        return {"frame": ["missing_rate", "time_series"]}
    if category in {"source", "preprocess", "feature"}:
        return {"frame": ["missing_rate"]}
    if model_task == "regression" or category == "postprocess":
        return {"scored": ["prediction_scatter"]}
    if code in REGRESSION_EVALUATORS:
        return {"metrics": ["prediction_scatter", "residual_histogram"]}
    others: dict[str, dict[str, list[ObservationKind]]] = {
        "classification_metrics": {"metrics": ["confusion_matrix"]},
        "anomaly_model": {"metrics": ["anomaly_rate"]},
        "anomaly_distance": {"metrics": ["anomaly_rate"]},
        "correlation": {"frame": ["correlation_heatmap"]},
        "describe_stats": {"frame": ["quantile_box"]},
    }
    return others.get(code, {})
