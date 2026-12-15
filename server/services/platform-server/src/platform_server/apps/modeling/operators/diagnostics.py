"""诊断类评估算子：残差分析、特征重要性、交叉验证。

与 `evaluate.py` 的区别是问的问题不同：那边答「拟合得好不好」，这边答「错在
哪一边」「哪一列在起作用」。分类都是 `evaluate`，分模块只为把两边各自的行数
压在上限内。
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    CONTRACT_METRICS,
    CONTRACT_MODEL,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.evalblocks import (
    Folds,
    Importances,
    fold_blocks,
    importance_blocks,
    residual_blocks,
)
from platform_server.apps.modeling.operators.evalstats import (
    Scored,
    even_sample,
    quantile_at,
    repeat_spread,
    scored_of,
)
from platform_server.apps.modeling.operators.evaluate import (
    DEFAULT_RESIDUAL_BINS,
    DEFAULT_SCATTER_POINTS,
    residual_histogram,
    scored_columns_of,
)
from platform_server.apps.modeling.operators.frame import (
    ROLE_FEATURE,
    Frame,
    frame_input,
    numbers_of,
    select_rows,
    with_column_values,
    with_roles,
)
from platform_server.apps.modeling.operators.model import (
    TASK_CLASSIFICATION,
    TASK_REGRESSION,
)
from platform_server.apps.modeling.operators.model_restore import restore_model
from platform_server.apps.modeling.operators.payloads import (
    MetricsPayload,
    ModelPayload,
)
from platform_server.apps.modeling.operators.registry import (
    register_operator,
    registry,
)
from platform_server.apps.modeling.operators.reporting import ReportBlock

# 分母为零的判据，与 `evaluate.py` 那份同义
_ZERO = 0.0


class ResidualAnalysisConfig(OperatorConfig):
    """残差分析的参数。"""

    bins: int = Field(
        default=DEFAULT_RESIDUAL_BINS,
        ge=5,
        le=100,
        title="直方图区间数",
        description="用于绘制残差分布直方图",
    )


@register_operator
class ResidualAnalysis(OperatorBase):
    """残差分析：偏在哪一边、散得多开、尾巴有多长。

    ⚠ 与回归评估分开是因为两者回答的问题不同：R² 说「拟合得好不好」，残差统计
    说「错在哪一边」。一个偏均值明显不为零的模型，R² 可以很高——那是系统性偏差，
    只在残差上看得出来。
    """

    CODE = "residual_analysis"
    NAME = "残差分析"
    DESCRIPTION = "分析残差的偏移方向、离散程度和分布形态"
    CATEGORY = "evaluate"
    ICON = "chart-mixed"
    CONFIG_MODEL = ResidualAnalysisConfig
    INPUTS = (
        PortSpec(
            name="scored",
            contract=CONTRACT_FRAME,
            label="打分",
            description="上游模型在测试集上的真实值与预测值",
        ),
    )
    OUTPUTS = (
        PortSpec(name="metrics", contract=CONTRACT_METRICS, label="残差统计"),
    )
    # 推理时不评估
    ENABLED_IN_SERVING = False

    @property
    def _config(self) -> ResidualAnalysisConfig:
        if not isinstance(
            self.config, ResidualAnalysisConfig
        ):  # pragma: no cover —— 参数由注册表按算子造，型别不会错
            raise OperatorError("残差分析拿到了不匹配的参数")
        return self.config

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._seen: _Residuals | None = None

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """算残差的几个统计量与它的分布。

        Args: inputs。
        """
        scored = frame_input(inputs, "scored")
        truth, predicted = scored_columns_of(scored)
        seen = scored_of(truth, predicted, scored.index)
        metrics = _residual_stats(seen.residuals)
        self._seen = _Residuals(scored=seen, metrics=metrics)
        pairs = tuple(zip(truth, predicted, strict=True))
        return {
            "metrics": MetricsPayload(
                task=TASK_REGRESSION,
                metrics=metrics,
                pairs=even_sample(pairs, DEFAULT_SCATTER_POINTS),
                is_truncated=len(pairs) > DEFAULT_SCATTER_POINTS,
                residual_bins=residual_histogram(
                    list(seen.residuals), self._config.bins
                ),
            )
        }

    def report(self) -> tuple[ReportBlock, ...]:
        """口径、五个统计量、残差分布，以及画得出来的 QQ 与残差随时间。"""
        seen = self._seen
        if seen is None:
            return ()
        return residual_blocks(seen.scored, seen.metrics, self._config.bins)


@dataclass(frozen=True)
class _Residuals:
    """一次残差分析实际看到了什么，`report()` 照它讲。"""

    scored: Scored
    metrics: dict[str, float | None]


class FeatureImportanceConfig(OperatorConfig):
    """特征重要性的参数。"""

    repeats: int = Field(
        default=5,
        ge=1,
        le=50,
        title="每列置换次数",
        description="对多次随机置换后的评分变化取平均。增加次数可减少随机波动，但会延长计算时间",
    )
    random_state: int = Field(
        default=42,
        ge=0,
        le=2**32 - 1,
        title="随机种子",
        description="固定种子便于复现特征置换顺序",
    )


@register_operator
class FeatureImportance(OperatorBase):
    """置换重要性：把一列打乱，看模型掉多少分。

    ⚠ 不拿系数绝对值当重要性：那只有在特征已经标准化时才可比，而画布上完全可以
    不接标准化——那时候「单位大的列系数小」会被读成「这列不重要」，是一个看着
    合理的错数。打乱一列再打分是跟量纲无关的，且对任何算法都成立。
    """

    CODE = "feature_importance"
    REQUIRES_MODEL_ARTIFACT = True
    NAME = "特征重要性"
    DESCRIPTION = "根据单列随机置换前后的模型评分变化评估特征重要性"
    CATEGORY = "evaluate"
    ICON = "chart-column"
    CONFIG_MODEL = FeatureImportanceConfig
    INPUTS = (
        PortSpec(name="model", contract=CONTRACT_MODEL, label="模型"),
        PortSpec(
            name="test",
            contract=CONTRACT_FRAME,
            label="测试集",
            description="带特征列与目标列的那一份，与打分帧不是一回事",
        ),
    )
    OUTPUTS = (
        PortSpec(name="metrics", contract=CONTRACT_METRICS, label="重要性"),
    )
    # 推理时不评估
    ENABLED_IN_SERVING = False

    @property
    def _config(self) -> FeatureImportanceConfig:
        if not isinstance(
            self.config, FeatureImportanceConfig
        ):  # pragma: no cover —— 参数由注册表按算子造，型别不会错
            raise OperatorError("特征重要性拿到了不匹配的参数")
        return self.config

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._seen: Importances | None = None
        self._input_estimator: object | None = None

    def attach_estimator(self, estimator: object) -> None:
        """接收子进程已校验的上游训练产物；Args: estimator。"""
        self._input_estimator = estimator

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """逐列打乱再打分，掉的分就是这一列的重要性。

        ⚠ 指标字典**留空**：这一步的键是列名不是指标名，塞进扁平的 metrics 里
        会与指标键撞名——某列恰好叫 `mape` 时，无量纲的 ΔR² 会被印上百分号
        （docs/MODELING_RESULT_VIEW_DESIGN.md R-34）。按列的数一律走块。
        Args: inputs。
        """
        payload = inputs.get("model")
        if not isinstance(payload, ModelPayload):
            raise OperatorError("输入端口 model 上没有模型")
        test = frame_input(inputs, "test")
        self._seen = self._importances(
            restore_model(payload, self._input_estimator), payload, test
        )
        return {"metrics": MetricsPayload(task=payload.task)}

    def report(self) -> tuple[ReportBlock, ...]:
        """口径、打乱前的基线分、按列降序的重要性排行。"""
        seen = self._seen
        return () if seen is None else importance_blocks(seen)

    def _importances(
        self, model: OperatorBase, payload: ModelPayload, test: Frame
    ) -> Importances:
        """逐列算一遍重要性，按它降序排好。Args: model, payload, test。"""
        if test.row_count == 0:
            raise OperatorError("测试集为空，无法计算特征重要性")
        config = self._config
        target = _target_values(test, _supervised_target(payload))
        probe = _Probe(
            model=model,
            payload=payload,
            test=test,
            target=target,
            baseline=_scored_by_task(
                payload.task, target, model.predict_rows(test)
            ),
            repeats=config.repeats,
            seed=config.random_state,
        )
        items = [_column_item(probe, key) for key in payload.feature_keys]
        items.sort(key=_rank, reverse=True)
        return Importances(
            items=tuple(items),
            baseline=probe.baseline,
            score_kind=_score_kind(payload.task),
            rows=test.row_count,
            repeats=config.repeats,
        )


@dataclass(frozen=True)
class _Probe:
    """打乱一列要用的一整包。打成一包是因为形参上限是 5。"""

    model: OperatorBase
    payload: ModelPayload
    test: Frame
    target: list[float]
    baseline: float
    repeats: int
    seed: int


def _column_item(probe: _Probe, key: str) -> dict[str, Any]:
    """一列打乱 R 遍之后掉的分：均值与几遍之间的波动。

    Args: probe, key。
    """
    drops = [
        probe.baseline
        - _scored_by_task(
            probe.payload.task,
            probe.target,
            probe.model.predict_rows(
                _shuffled(probe.test, key, probe.seed + turn)
            ),
        )
        for turn in range(probe.repeats)
    ]
    return {
        "name": key,
        "value": sum(drops) / len(drops),
        "spread": repeat_spread(drops),
    }


def _rank(item: dict[str, Any]) -> float:
    """排序用的那个数。

    Args: item。
    """
    return float(item["value"])


def _score_kind(task: str) -> str:
    """这一份分是什么口径：回归给 R²、分类给准确率。

    Args: task。
    """
    return "r2" if task == TASK_REGRESSION else "accuracy"


def _residual_stats(residuals: Sequence[float]) -> dict[str, float | None]:
    """残差的五个统计量。

    ⚠ 均值单独列出来：它明显不为零就是系统性偏差，而 R² 看不出这一点。
    Args: residuals。
    """
    count = len(residuals)
    mean = sum(residuals) / count
    variance = sum((value - mean) ** 2 for value in residuals) / count
    ordered = sorted(residuals)
    return {
        "residual_mean": mean,
        "residual_std": variance**0.5,
        "residual_p05": quantile_at(ordered, 0.05),
        "residual_p95": quantile_at(ordered, 0.95),
        "residual_max_abs": max(abs(value) for value in residuals),
    }


def _target_values(test: Frame, target_key: str) -> list[float]:
    """测试集上的真实值。

    Args: test, target_key。
    """
    values = numbers_of(test, target_key)
    if any(value is None for value in values):
        raise OperatorError("测试集的目标列里有空值，算不出重要性")
    return [float(value or _ZERO) for value in values]


def _scored_by_task(
    task: str, truth: list[float], predicted: list[float]
) -> float:
    """按任务挑一个「越大越好」的分：回归用 R²，分类用准确率。

    Args: task, truth, predicted。
    """
    if task == TASK_CLASSIFICATION:
        hit = sum(
            1
            for actual, guess in zip(truth, predicted, strict=True)
            if actual == guess
        )
        return hit / len(truth)
    mean = sum(truth) / len(truth)
    total = sum((value - mean) ** 2 for value in truth)
    if total == _ZERO:
        raise OperatorError("测试集的目标列没有变化，算不出重要性")
    squared = sum(
        (actual - guess) ** 2
        for actual, guess in zip(truth, predicted, strict=True)
    )
    return 1.0 - squared / total


def _shuffled(frame: Frame, key: str, seed: int) -> Frame:
    """把一列的取值打乱，其余原样。

    ⚠ 种子定死：不定的话同一份数据每次算出来的重要性都不一样，而用户会以为
    是模型在变。
    Args: frame, key, seed。
    """
    values = frame.values_of(key)
    generator = np.random.default_rng(seed)
    order = [int(item) for item in generator.permutation(len(values))]
    return with_column_values(frame, key, [values[index] for index in order])


# 折数的上下限
MIN_FOLDS = 2
MAX_FOLDS = 20

type FoldMethod = Literal["forward_chain", "kfold"]


class CrossValidateConfig(OperatorConfig):
    """交叉验证的参数。"""

    folds: int = Field(
        default=5,
        ge=MIN_FOLDS,
        le=MAX_FOLDS,
        title="折数",
        description="前向链验证中，首段仅用于训练",
    )
    method: FoldMethod = Field(
        default="forward_chain",
        title="交叉验证方法",
        description=(
            "forward_chain=前向链（仅用测试段之前的数据训练）；"
            "kfold=K 折（各段轮流作为测试集）；"
            "时序数据使用 K 折可能引入未来信息，导致评估结果偏高"
        ),
    )


@register_operator
class CrossValidate(OperatorBase):
    """把同一套配置在若干折上各训一遍，看指标稳不稳。

    ⚠ 默认**前向链**而不是等分 K 折：台账数据是时序的，等分折会拿未来的行去训
    过去的行，指标虚高而上线崩——这与切分算子默认时序切是同一条理由。
    ⚠ 它读的是**建模那一步的算法与超参**，自己不认识任何具体算法：加一个新的
    建模算子时这里不用改。
    """

    CODE = "cross_validate"
    NAME = "交叉验证"
    DESCRIPTION = "分轮训练并汇总各折评估指标、均值与波动情况"
    CATEGORY = "evaluate"
    ICON = "refresh-cw"
    CONFIG_MODEL = CrossValidateConfig
    INPUTS = (
        PortSpec(name="model", contract=CONTRACT_MODEL, label="模型"),
        PortSpec(
            name="frame",
            contract=CONTRACT_FRAME,
            label="全量数据",
            description="切分**之前**那一份——交叉验证要自己切",
        ),
    )
    OUTPUTS = (
        PortSpec(name="metrics", contract=CONTRACT_METRICS, label="指标"),
    )
    # 推理时不评估
    ENABLED_IN_SERVING = False

    @property
    def _config(self) -> CrossValidateConfig:
        if not isinstance(
            self.config, CrossValidateConfig
        ):  # pragma: no cover —— 参数由注册表按算子造，型别不会错
            raise OperatorError("交叉验证拿到了不匹配的参数")
        return self.config

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._seen: Folds | None = None

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """逐折训练、逐折打分，最后给均值与波动。

        Args: inputs。
        """
        payload = inputs.get("model")
        if not isinstance(payload, ModelPayload):
            raise OperatorError("输入端口 model 上没有模型")
        frame = with_roles(
            frame_input(inputs, "frame"), target_key=_supervised_target(payload)
        )
        _refuse_other_features(frame, payload)
        spans = _folds(frame.row_count, self._config.folds, self._config.method)
        scores = [
            _fold_score(payload, frame, train, test) for train, test in spans
        ]
        self._seen = Folds(
            scores=tuple(scores),
            spans=tuple(spans),
            configured=self._config.folds,
            rows=frame.row_count,
            score_kind=_score_kind(payload.task),
        )
        return {
            "metrics": MetricsPayload(
                task=payload.task, metrics=_summary(scores)
            )
        }

    def report(self) -> tuple[ReportBlock, ...]:
        """配置对实得的账、逐折分数、每折的训练段与测试段。"""
        seen = self._seen
        return () if seen is None else fold_blocks(seen)


def _refuse_other_features(frame: Frame, payload: ModelPayload) -> None:
    """帧上的特征列必须就是模型的特征列（按集合比），否则重训的是另一个模型。

    Args: frame, payload。
    """
    seen = set(frame.keys_by_role(ROLE_FEATURE))
    wanted = set(payload.feature_keys)
    if seen != wanted:
        extra = "、".join(sorted(seen - wanted)) or "无"
        missing = "、".join(sorted(wanted - seen)) or "无"
        raise OperatorError(
            f"交叉验证的数据列与模型特征不一致（多出：{extra}；缺少：{missing}），"
            "请把它接在切分算子的输入那一路上"
        )


def _folds(
    row_count: int, folds: int, method: FoldMethod
) -> list[tuple[list[int], list[int]]]:
    """每一折的训练行与测试行下标。

    ⚠ 前向链只出 `folds - 1` 折：第一块没有「它之前的行」可以训。
    Args: row_count, folds, method。
    """
    width = row_count // folds
    if width < 1:
        raise OperatorError(
            f"只有 {row_count} 行，切不出 {folds} 折——请减少折数或多取些数据"
        )
    made: list[tuple[list[int], list[int]]] = []
    for index in range(folds):
        start = index * width
        stop = row_count if index == folds - 1 else start + width
        test = list(range(start, stop))
        train = (
            list(range(start))
            if method == "forward_chain"
            else [*range(start), *range(stop, row_count)]
        )
        if train:
            made.append((train, test))
    if not made:
        raise OperatorError("一折都切不出来，请检查折数与数据量")
    return made


def _fold_score(
    payload: ModelPayload, frame: Frame, train: list[int], test: list[int]
) -> float:
    """一折上的分：回归给 R²，分类给准确率。

    Args: payload, frame, train, test。
    """
    model, _ = registry.build(payload.algo, dict(payload.hyper_params))
    model.bind_runtime(tz_offset_minutes=0, split_plan=None)
    model.run(
        {
            "train": select_rows(frame, train),
            "test": select_rows(frame, test),
        }
    )
    tested = select_rows(frame, test)
    truth = [
        float(value or _ZERO)
        for value in numbers_of(tested, _supervised_target(payload))
    ]
    return _scored_by_task(payload.task, truth, model.predict_rows(tested))


def _summary(scores: list[float]) -> dict[str, float | None]:
    """每折的分折成三个数：均值、波动、最差的那一折。

    ⚠ 只给均值是不够的：几折之间差得很远才是这条评估要说的事——那意味着模型
    对切在哪儿很敏感，换一段数据就不灵了。
    Args: scores。
    """
    mean = sum(scores) / len(scores)
    variance = sum((value - mean) ** 2 for value in scores) / len(scores)
    return {
        "folds": float(len(scores)),
        "score_mean": mean,
        "score_std": variance**0.5,
        "score_worst": min(scores),
    }


def _supervised_target(payload: ModelPayload) -> str:
    if payload.target_key is None:
        raise OperatorError("这一步需要有目标列的监督模型，不能用于异常检测")
    return payload.target_key
