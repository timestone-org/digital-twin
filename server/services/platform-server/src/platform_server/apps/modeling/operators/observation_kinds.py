"""按算子和具名输出声明可观察的运行结果。"""

from platform_server.apps.modeling.protocols import ObservationKind

SPLITS = frozenset({"split_dataset", "split_samples"})  # 数据切分算子
TIME_SOURCES = frozenset(  # 带时间轴的数据源与特征算子
    {
        "ledger_source",
        "bdm_source",
        "resample",
        "lag_feature",
        "rolling_feature",
    }
)
POSTPROCESSORS = frozenset(  # 预测后处理算子
    {
        "clamp_prediction",
        "replace_prediction",
        "round_prediction",
        "hvac_compliance_zero",
    }
)
REGRESSORS = frozenset(  # 回归模型算子
    {"linear_regression", "tree_regressor", "regression_model"}
)
# 分类模型算子
CLASSIFIERS = frozenset({"logistic_regression", "classification_model"})
# 回归评估算子
REGRESSION_EVALUATORS = frozenset({"regression_metrics", "residual_analysis"})


def observation_ports(
    code: str, category: str
) -> dict[str, list[ObservationKind]]:
    """读取一种算子的端口观察目录。Args: code, category。"""
    if code in SPLITS:
        return {
            port: ["missing_rate", "time_series"] for port in ("train", "test")
        }
    if code in TIME_SOURCES:
        return {"frame": ["missing_rate", "time_series"]}
    if category in {"source", "preprocess", "feature"}:
        return {"frame": ["missing_rate"]}
    if code in REGRESSORS or code in POSTPROCESSORS:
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
