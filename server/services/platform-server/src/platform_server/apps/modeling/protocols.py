"""定义建模流程的闭合状态、触发来源、任务类型与服务通道集合。"""

from typing import Literal, get_args

# 一次运行的生命周期状态
RunStatus = Literal[
    "cancelled", "cancelling", "failed", "pending", "running", "succeeded"
]

RUN_STATUSES: tuple[str, ...] = tuple(sorted(get_args(RunStatus)))  # 运行状态集

# 在途运行状态集合
ACTIVE_RUN_STATUSES: tuple[str, ...] = ("cancelling", "pending", "running")

# 节点执行状态集合
NodeRunStatus = Literal[
    "cancelled",
    "cancelling",
    "failed",
    "pending",
    "running",
    "skipped",
    "succeeded",
]

# 节点状态全集
NODE_RUN_STATUSES: tuple[str, ...] = tuple(sorted(get_args(NodeRunStatus)))

# 运行发起来源
RunTrigger = Literal["api", "manual", "schedule"]

RUN_TRIGGERS: tuple[str, ...] = tuple(sorted(get_args(RunTrigger)))  # 触发来源

# 建模任务类型
ModelTask = Literal[
    "anomaly_detection", "classification", "regression", "rule_calculation"
]

MODEL_TASKS: tuple[str, ...] = tuple(sorted(get_args(ModelTask)))  # 任务类型集

TRAINED_MODEL_TASKS: tuple[str, ...] = (  # 可训练任务类型集
    "anomaly_detection",
    "classification",
    "regression",
)

# 推理服务参数传递通道
ServingChannel = Literal["binary", "json"]

# 服务通道全集
SERVING_CHANNELS: tuple[str, ...] = tuple(sorted(get_args(ServingChannel)))


def sql_values(values: tuple[str, ...]) -> str:
    """将取值集合渲染为 SQL 字面量列表。Args: values。"""
    return ", ".join(f"'{value}'" for value in values)


ObservationKind = Literal[
    "missing_rate",
    "prediction_scatter",
    "residual_histogram",
    "confusion_matrix",
    "anomaly_rate",
    "time_series",
    "correlation_heatmap",
    "quantile_box",
]
