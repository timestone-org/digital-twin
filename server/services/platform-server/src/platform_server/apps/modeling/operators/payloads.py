"""定义训练模型描述与评估指标两类端口负载结构。"""

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class ModelPayload:
    """已训练模型的纯数据描述负载。"""

    algo: str
    task: str
    feature_keys: tuple[str, ...]
    target_key: str | None
    hyper_params: dict[str, Any] = field(default_factory=dict[str, Any])
    fitted: dict[str, Any] = field(default_factory=dict[str, Any])
    #: 可服务通道标识
    serving_channel: str = "json"


@dataclass(frozen=True)
class MetricsPayload:
    """评估指标与可视化图表数据负载。"""

    task: str
    metrics: dict[str, float | None] = field(
        default_factory=dict[str, float | None]
    )
    #: 真实值与预测值散点对
    pairs: tuple[tuple[float, float], ...] = ()
    is_truncated: bool = False
    #: 残差直方图分箱数据
    residual_bins: tuple[tuple[float, float, int], ...] = ()
    #: 分类混淆矩阵类别标签
    labels: tuple[str, ...] = ()
    #: 归一化后的正类显示标签
    positive_label_text: str = ""
    #: 分类混淆矩阵计数
    matrix: tuple[tuple[int, ...], ...] = ()
    evaluation_sample_key: str | None = None
    evaluation_sample_rows: int | None = None
