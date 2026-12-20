"""提供基于共同保留样本比较新旧空调模型的训练评估能力。"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from statistics import mean

from integration.legacy_hvac.artifact import (
    ModelBundle,
    SealedArtifact,
    load,
    predict_mixture,
)
from integration.legacy_hvac.training import TrainedModel, train
from platform_server.apps.hvac.modeling.curation import curate
from platform_server.apps.hvac.modeling.evaluation import set_key
from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    build_row,
    instant_compliance,
    prediction_conditions,
)
from platform_server.apps.hvac.rooms import RoomUnit

_MIN_VALIDATION_ROWS = 5  # 最少验证样本数
_MAX_VALIDATION_ROWS = 100  # 最多验证样本数


@dataclass(frozen=True)
class FitSettings:
    """封装单次模型拟合所需的业务配置参数。"""

    units: Sequence[RoomUnit]
    timezone: str
    half_life_days: float
    serving_sets: Sequence[Sequence[str]]


@dataclass(frozen=True)
class Incumbent:
    """封装现用模型工件及其已覆盖的数据窗口边界。"""

    artifact: SealedArtifact
    window_end: datetime


@dataclass(frozen=True)
class Comparison:
    """表示新旧模型在同一验证集上的误差对比结果。"""

    sample_count: int
    incumbent_mae: float
    candidate_mae: float
    incumbent_mse: float
    candidate_mse: float

    @property
    def is_improved(self) -> bool:
        """判断候选模型误差是否优于现用模型。"""
        return (
            self.candidate_mae < self.incumbent_mae - 1e-9
            and self.candidate_mse <= self.incumbent_mse + 1e-9
        )


@dataclass(frozen=True)
class FitResult:
    """封装候选拟合产出及其自动评估结论。"""

    trained: TrainedModel | None
    comparison: Comparison | None = None
    reason: str | None = None


def fit_candidate(
    samples: Sequence[EpisodeSample],
    settings: FitSettings,
    incumbent: Incumbent | None,
) -> FitResult:
    """训练候选模型并在必要时与现用模型对比评估。

    Args: samples, settings, incumbent。
    """
    training = samples
    validation: Sequence[EpisodeSample] = ()
    if incumbent is not None:
        validation = _holdout(samples, settings, incumbent.window_end)
        if len(validation) < _MIN_VALIDATION_ROWS:
            return FitResult(
                None, reason="新增同口径的非零验证样本少于 5 条，保留现用模型"
            )
        boundary = validation[0].conditions.started_at
        training = [
            sample
            for sample in samples
            if sample.conditions.started_at < boundary
        ]
    candidate = train(
        training,
        units=settings.units,
        timezone=settings.timezone,
        half_life_days=settings.half_life_days,
        serving_sets=settings.serving_sets,
    )
    if incumbent is None:
        return FitResult(candidate)
    comparison = compare(validation, incumbent.artifact, candidate.artifact)
    if not comparison.is_improved:
        return FitResult(
            None, comparison, "候选模型在共同验证集上的 MAE 未下降或 MSE 上升"
        )
    return FitResult(candidate, comparison)


def _holdout(
    samples: Sequence[EpisodeSample],
    settings: FitSettings,
    window_end: datetime,
) -> list[EpisodeSample]:
    """筛选用于对比评估的新增保留样本。

    Args: samples, settings, window_end。
    """
    eligible_sets = {set_key(group) for group in settings.serving_sets}
    fresh = [
        sample
        for sample in samples
        if sample.conditions.started_at > window_end
        and sample.duration_minutes > 0
        and set_key(sample.conditions.running_set) in eligible_sets
    ]
    valid = sorted(
        curate(fresh, units=settings.units, timezone=settings.timezone).kept,
        key=lambda sample: sample.conditions.started_at,
    )
    count = min(
        _MAX_VALIDATION_ROWS, max(_MIN_VALIDATION_ROWS, len(valid) // 5)
    )
    return valid[-count:]


def compare(
    samples: Sequence[EpisodeSample],
    incumbent: SealedArtifact,
    candidate: SealedArtifact,
) -> Comparison:
    """计算两份已封存工件在同一验证集上的误差对比。

    Args: samples, incumbent, candidate。
    """
    old = _open_bundle(incumbent)
    new = _open_bundle(candidate)
    if old.units != new.units or old.timezone != new.timezone:
        raise CandidateNotComparable("现用与候选模型的机组或时区不同")
    old_errors = _absolute_errors(old, samples)
    new_errors = _absolute_errors(new, samples)
    return Comparison(
        sample_count=len(samples),
        incumbent_mae=mean(old_errors),
        candidate_mae=mean(new_errors),
        incumbent_mse=mean(error**2 for error in old_errors),
        candidate_mse=mean(error**2 for error in new_errors),
    )


class CandidateNotComparable(Exception):
    """表示模型工件之间无法进行有效对比的异常。"""


def _open_bundle(artifact: SealedArtifact) -> ModelBundle:
    """加载并打开已封存的模型工件。

    Args: artifact。
    """
    return load(
        artifact.payload,
        digest=artifact.digest,
        format_version=artifact.format_version,
        trained_sklearn_version=artifact.sklearn_version,
    )


def _absolute_errors(
    bundle: ModelBundle, samples: Sequence[EpisodeSample]
) -> list[float]:
    """计算模型对指定样本集的绝对预测误差列表。

    Args: bundle, samples。
    """
    return [
        abs(_p50(bundle, sample) - sample.duration_minutes)
        for sample in samples
    ]


def _p50(bundle: ModelBundle, sample: EpisodeSample) -> float:
    """计算模型对单个样本的中位时长预测值。

    Args: bundle, sample。
    """
    conditions = prediction_conditions(
        sample.conditions, should_keep_idle=False
    )
    known = instant_compliance(
        conditions, units=bundle.units, timezone=bundle.timezone
    )
    pair, _ = bundle.pair_for(
        set_key(conditions.running_set), known_compliance=known
    )
    if not pair.supports_start(known):
        raise CandidateNotComparable("工件没有非零时长拟合结果")
    row = build_row(conditions, units=bundle.units, timezone=bundle.timezone)
    return predict_mixture(pair, row, known_compliance=known).p50
