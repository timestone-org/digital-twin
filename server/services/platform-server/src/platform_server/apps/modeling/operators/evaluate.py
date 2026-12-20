"""评估算子：将打分结果转换为回归与分类指标及可视化数据。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    CONTRACT_METRICS,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.classification_average import (
    classification_averages,
)
from platform_server.apps.modeling.operators.evalblocks import (
    Classified,
    classification_blocks,
    regression_blocks,
)
from platform_server.apps.modeling.operators.evalcurves import BINARY_CLASSES
from platform_server.apps.modeling.operators.evalstats import (
    Scored,
    deviation_of,
    even_sample,
    scored_of,
)
from platform_server.apps.modeling.operators.evaluation_samples import (
    evaluation_sample_key,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    Frame,
    frame_input,
    numbers_of,
)
from platform_server.apps.modeling.operators.model import (
    SCORED_PRED,
    SCORED_PROBA,
    SCORED_TRUE,
    TASK_CLASSIFICATION,
    TASK_REGRESSION,
)
from platform_server.apps.modeling.operators.payloads import MetricsPayload
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock

DEFAULT_SCATTER_POINTS = 500  # 散点图默认点数上限
DEFAULT_RESIDUAL_BINS = 20  # 残差直方图默认区间数
_ZERO = 0.0  # 数值零基准


def _ratio(part: int, whole: int) -> float | None:
    """计算比率，分母为零时返回空值。Args: part, whole。"""
    return None if whole == 0 else part / whole


class RegressionMetricsConfig(OperatorConfig):
    """回归评估算子的配置参数。"""

    residual_bins: int = Field(
        default=DEFAULT_RESIDUAL_BINS,
        ge=5,
        le=100,
        title="残差直方图区间数",
        description="用于绘制残差分布直方图",
    )
    max_scatter_points: int = Field(
        default=DEFAULT_SCATTER_POINTS,
        ge=50,
        le=5000,
        title="散点图点数上限",
        description="真实-预测散点最多带回多少个点，超出的部分标为已截断",
    )


@register_operator
class RegressionMetrics(OperatorBase):
    """计算回归任务评估指标、散点与残差分布。"""

    CODE = "regression_metrics"  # 算子编码
    NAME = "回归评估"  # 算子显示名
    # 算子描述
    DESCRIPTION = "按测试集上的真实值与预测值算回归指标，并给出散点与残差分布"
    CATEGORY = "evaluate"  # 算子分类
    ICON = "chart-column"  # 算子图标
    CONFIG_MODEL = RegressionMetricsConfig  # 参数模型
    INPUTS = (  # 输入端口定义
        PortSpec(
            name="scored",
            contract=CONTRACT_FRAME,
            label="打分",
            description="上游模型在测试集上的真实值与预测值",
        ),
    )
    OUTPUTS = (  # 输出端口定义
        PortSpec(name="metrics", contract=CONTRACT_METRICS, label="指标"),
    )
    ENABLED_IN_SERVING = False  # 推理阶段不执行评估

    @property
    def _config(self) -> RegressionMetricsConfig:
        """获取已校验的回归评估配置。"""
        config = self.config
        if not isinstance(
            config, RegressionMetricsConfig
        ):  # pragma: no cover  # 注册表保证参数类型
            raise OperatorError("回归评估拿到了不匹配的参数")
        return config

    def __init__(self, config: OperatorConfig) -> None:
        """初始化回归评估算子实例。Args: config。"""
        super().__init__(config)
        self._seen: _Evaluated | None = None

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """计算回归指标与分布数据。Args: inputs。"""
        config = self._config
        scored = frame_input(inputs, "scored")
        truth, predicted = scored_columns_of(scored)
        seen = scored_of(truth, predicted, scored.index)
        metrics = _metrics_of(truth, seen.residuals)
        self._seen = _Evaluated(scored=seen, metrics=metrics)
        limit = config.max_scatter_points
        return {
            "metrics": MetricsPayload(
                task=TASK_REGRESSION,
                metrics=metrics,
                pairs=even_sample(
                    tuple(zip(truth, predicted, strict=True)), limit
                ),
                is_truncated=len(truth) > limit,
                residual_bins=residual_histogram(
                    list(seen.residuals), config.residual_bins
                ),
                evaluation_sample_key=evaluation_sample_key(
                    scored, truth, TASK_REGRESSION, (self.SPEC_VERSION,)
                ),
                evaluation_sample_rows=len(truth),
            )
        }

    def report(self) -> tuple[ReportBlock, ...]:
        """生成回归评估结果报告块。"""
        seen = self._seen
        if seen is None:
            return ()
        config = self._config
        return regression_blocks(
            seen.scored,
            seen.metrics,
            config.residual_bins,
            config.max_scatter_points,
        )


@dataclass(frozen=True)
class _Evaluated:
    """记录单次回归评估的样本与指标结果。"""

    scored: Scored
    metrics: dict[str, float | None]


def scored_columns_of(scored: Frame) -> tuple[list[float], list[float]]:
    """提取并校验打分帧中的真实值与预测值列。Args: scored。"""
    truth = numbers_of(scored, SCORED_TRUE)
    predicted = numbers_of(scored, SCORED_PRED)
    if not truth:
        raise OperatorError("测试集一行都没有，算不出指标")
    if any(value is None for value in truth + predicted):
        raise OperatorError("打分结果里有空值，算不出指标")
    return (
        [float(value or _ZERO) for value in truth],
        [float(value or _ZERO) for value in predicted],
    )


def _metrics_of(
    truth: list[float], residuals: Sequence[float]
) -> dict[str, float | None]:
    """计算回归评估指标与残差统计量。Args: truth, residuals。"""
    count = len(truth)
    mean = sum(truth) / count
    total = sum((value - mean) ** 2 for value in truth)
    squared = sum(value**2 for value in residuals)
    relatives = [
        abs(residual) / abs(actual)
        for actual, residual in zip(truth, residuals, strict=True)
        if actual != _ZERO
    ]
    return {
        "r2": None if total == _ZERO else 1.0 - squared / total,
        "rmse": (squared / count) ** 0.5,
        "mae": sum(abs(value) for value in residuals) / count,
        "mape": (
            None if not relatives else sum(relatives) / len(relatives) * 100.0
        ),
        "max_error": max(abs(value) for value in residuals),
        "residual_mean": sum(residuals) / count,
        "residual_std": deviation_of(residuals),
    }


def residual_histogram(
    residuals: Sequence[float], bins: int
) -> tuple[tuple[float, float, int], ...]:
    """统计残差分布直方图区间与频数。Args: residuals, bins。"""
    low, high = min(residuals), max(residuals)
    if low == high:
        return ((low, high, len(residuals)),)
    width = (high - low) / bins
    counts = [0] * bins
    for value in residuals:
        index = min(int((value - low) / width), bins - 1)
        counts[index] += 1
    return tuple(
        (low + width * index, low + width * (index + 1), counts[index])
        for index in range(bins)
    )


class ClassificationMetricsConfig(OperatorConfig):
    """分类评估算子的配置参数。"""

    average: Literal["binary", "macro", "weighted"] = Field(
        default="binary",
        title="分类汇总口径",
        description="binary=指定类的一对其余；macro=各类等权，未定义项不参与；weighted=按真实样本数加权，未定义项不参与",
    )
    positive_label: float = Field(
        default=1.0,
        title="正类标签",
        description="按指定类别计算精确率、召回率和 F1 分数",
        json_schema_extra={"x-dt-visible-when": {"average": ["binary"]}},
    )


@register_operator
class ClassificationMetrics(OperatorBase):
    """计算分类任务评估指标与混淆矩阵。"""

    CODE = "classification_metrics"  # 算子编码
    SPEC_VERSION = "1.2"  # 算子规格版本
    NAME = "分类评估"  # 算子显示名
    # 算子描述
    DESCRIPTION = "按测试集上的真实类目与预测类目算分类指标，并给出混淆矩阵"
    CATEGORY = "evaluate"  # 算子分类
    ICON = "list-checks"  # 算子图标
    CONFIG_MODEL = ClassificationMetricsConfig  # 参数模型
    INPUTS = (  # 输入端口定义
        PortSpec(
            name="scored",
            contract=CONTRACT_FRAME,
            label="打分",
            description="上游模型在测试集上的真实类目与预测类目",
        ),
    )
    OUTPUTS = (  # 输出端口定义
        PortSpec(name="metrics", contract=CONTRACT_METRICS, label="指标"),
    )
    ENABLED_IN_SERVING = False  # 推理阶段不执行评估

    @property
    def _config(self) -> ClassificationMetricsConfig:
        """获取已校验的分类评估配置。"""
        if not isinstance(
            self.config, ClassificationMetricsConfig
        ):  # pragma: no cover  # 注册表保证参数类型
            raise OperatorError("分类评估拿到了不匹配的参数")
        return self.config

    def __init__(self, config: OperatorConfig) -> None:
        """初始化分类评估算子实例。Args: config。"""
        super().__init__(config)
        self._seen: Classified | None = None

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """计算分类指标、混淆矩阵与评估结果。Args: inputs。"""
        scored = frame_input(inputs, "scored")
        truth, predicted = _scored_pairs(scored)
        labels = sorted({*truth, *predicted})
        texts = tuple(_label_text(item) for item in labels)
        matrix = _confusion(truth, predicted, labels)
        wanted = self._config.positive_label
        average = self._config.average
        metrics = (
            _classification_scores(truth, predicted, wanted)
            if average == "binary"
            else classification_averages(truth, predicted, average)
        )
        positive = (
            _label_text(wanted)
            if average == "binary"
            else (
                "各类等权（宏平均）"
                if average == "macro"
                else "按真实样本数加权"
            )
        )
        seen = Classified(
            metrics=metrics,
            labels=texts,
            matrix=matrix,
            positive_text=positive,
            rows=len(truth),
            average=average,
            probabilities=(
                _probabilities_of(scored, labels, wanted)
                if average == "binary"
                else None
            ),
            actual_positive=tuple(value == wanted for value in truth),
            predicted_positive=tuple(value == wanted for value in predicted),
        )
        self._seen = seen
        return {"metrics": self._payload(scored, truth, seen)}

    def _payload(
        self, scored: Frame, truth: Sequence[float], seen: Classified
    ) -> MetricsPayload:
        """封装分类指标与评估样本依据。Args: scored, truth, seen。"""
        positive = (
            self._config.positive_label if seen.average == "binary" else None
        )
        return MetricsPayload(
            task=TASK_CLASSIFICATION,
            metrics=seen.metrics,
            labels=seen.labels,
            matrix=seen.matrix,
            positive_label_text=seen.positive_text,
            evaluation_sample_key=evaluation_sample_key(
                scored,
                truth,
                TASK_CLASSIFICATION,
                (self.SPEC_VERSION, seen.average, positive),
            ),
            evaluation_sample_rows=seen.rows,
        )

    def report(self) -> tuple[ReportBlock, ...]:
        """生成分类评估结果报告块。"""
        seen = self._seen
        return () if seen is None else classification_blocks(seen)


def _scored_pairs(scored: Frame) -> tuple[list[float], list[float]]:
    """提取并校验分类打分帧中的真实类别与预测类别列。Args: scored。"""
    truth = numbers_of(scored, SCORED_TRUE)
    predicted = numbers_of(scored, SCORED_PRED)
    if not truth:
        raise OperatorError("测试集一行都没有，算不出指标")
    if any(value is None for value in (*truth, *predicted)):
        raise OperatorError("打分结果里有空值，算不出分类指标")
    return (
        [float(value or 0.0) for value in truth],
        [float(value or 0.0) for value in predicted],
    )


def _probabilities_of(
    scored: Frame, labels: list[float], positive: float
) -> tuple[float, ...] | None:
    """提取二分类指定正类的预测概率序列，不可用时返回空值。

    Args: scored, labels, positive。
    """
    if SCORED_PROBA not in scored.keys:
        return None
    if scored.column_of(SCORED_PROBA).dtype != DTYPE_NUMBER:
        return None
    values = numbers_of(scored, SCORED_PROBA)
    if any(value is None or not _ZERO <= value <= 1.0 for value in values):
        return None
    probabilities = tuple(float(value or _ZERO) for value in values)
    classes = scored.column_of(SCORED_PROBA).probability_classes
    if not classes and len(labels) == BINARY_CLASSES:
        classes = tuple(labels)
    if len(classes) != BINARY_CLASSES or positive not in classes:
        return None
    if positive == classes[0]:
        return tuple(1.0 - value for value in probabilities)
    return probabilities


def _classification_scores(
    truth: list[float], predicted: list[float], positive: float
) -> dict[str, float | None]:
    """计算二分类准确率、精确率、召回率与 F1 分数。

    Args: truth, predicted, positive。
    """
    hit = sum(
        1
        for actual, guess in zip(truth, predicted, strict=True)
        if actual == guess
    )
    true_positive = _counted(truth, predicted, positive, positive)
    false_positive = _counted(truth, predicted, None, positive)
    false_negative = _counted(truth, predicted, positive, None)
    precision = _ratio(true_positive, true_positive + false_positive)
    recall = _ratio(true_positive, true_positive + false_negative)
    return {
        "accuracy": _ratio(hit, len(truth)),
        "precision": precision,
        "recall": recall,
        "f1": _harmonic(precision, recall),
    }


def _counted(
    truth: list[float],
    predicted: list[float],
    actual: float | None,
    guess: float | None,
) -> int:
    """统计满足真实与预测类别条件的样本数。

    Args: truth, predicted, actual, guess。
    """
    total = 0
    for left, right in zip(truth, predicted, strict=True):
        actual_ok = left != guess if actual is None else left == actual
        guess_ok = right != actual if guess is None else right == guess
        if actual_ok and guess_ok:
            total += 1
    return total


def _confusion(
    truth: list[float], predicted: list[float], labels: list[float]
) -> tuple[tuple[int, ...], ...]:
    """生成真实类别与预测类别对应的混淆矩阵。Args: truth, predicted, labels。"""
    index = {label: position for position, label in enumerate(labels)}
    counts = [[0 for _ in labels] for _ in labels]
    for actual, guess in zip(truth, predicted, strict=True):
        counts[index[actual]][index[guess]] += 1
    return tuple(tuple(row) for row in counts)


def _label_text(value: float) -> str:
    """格式化类别标签的显示文本。Args: value。"""
    return str(int(value)) if value.is_integer() else str(value)


def _harmonic(left: float | None, right: float | None) -> float | None:
    """计算两个比率的调和平均值，无定义时返回空值。Args: left, right。"""
    if left is None or right is None or left + right == _ZERO:
        return None
    return 2 * left * right / (left + right)
