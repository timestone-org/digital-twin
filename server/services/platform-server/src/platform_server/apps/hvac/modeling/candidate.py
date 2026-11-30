"""用未参与拟合的共同样本比较两个空调模型。"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from statistics import mean

from platform_server.apps.hvac.modeling.artifact import (
    ModelBundle,
    SealedArtifact,
    load,
    predict_mixture,
)
from platform_server.apps.hvac.modeling.curation import curate
from platform_server.apps.hvac.modeling.evaluation import set_key
from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    build_row,
    instant_compliance,
)
from platform_server.apps.hvac.modeling.training import TrainedModel, train
from platform_server.apps.hvac.rooms import RoomUnit

_MIN_VALIDATION_ROWS = 5
_MAX_VALIDATION_ROWS = 100


@dataclass(frozen=True)
class FitSettings:
    """一次拟合需要的业务参数。"""

    units: Sequence[RoomUnit]
    timezone: str
    half_life_days: float
    serving_sets: Sequence[Sequence[str]]


@dataclass(frozen=True)
class Incumbent:
    """目前在服务的工件及其已见数据窗口。"""

    artifact: SealedArtifact
    window_end: datetime


@dataclass(frozen=True)
class Comparison:
    """同一验证集上的热行 P50 MAE。"""

    sample_count: int
    incumbent_mae: float
    candidate_mae: float

    @property
    def is_improved(self) -> bool:
        """误差严格下降才可替换。"""
        return self.candidate_mae < self.incumbent_mae - 1e-9


@dataclass(frozen=True)
class FitResult:
    """可启用工件及自动评估结论。"""

    trained: TrainedModel | None
    comparison: Comparison | None = None
    reason: str | None = None


def fit_candidate(
    samples: Sequence[EpisodeSample],
    settings: FitSettings,
    incumbent: Incumbent | None,
) -> FitResult:
    """训练候选，留出新样本并在同一批数据上做评估。"""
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
        return FitResult(None, comparison, "候选模型在共同验证集上的误差未下降")
    return FitResult(candidate, comparison)


def _holdout(
    samples: Sequence[EpisodeSample],
    settings: FitSettings,
    window_end: datetime,
) -> list[EpisodeSample]:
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
    """对相同的真实条件和目标计算两份已封存工件的 MAE。"""
    old = _open_bundle(incumbent)
    new = _open_bundle(candidate)
    if old.units != new.units or old.timezone != new.timezone:
        raise CandidateNotComparable("现用与候选模型的机组或时区不同")
    return Comparison(len(samples), _mae(old, samples), _mae(new, samples))


class CandidateNotComparable(Exception):
    """至少一份工件无法比较，继续保留现用工件。"""


def _open_bundle(artifact: SealedArtifact) -> ModelBundle:
    return load(
        artifact.payload,
        digest=artifact.digest,
        format_version=artifact.format_version,
        trained_sklearn_version=artifact.sklearn_version,
    )


def _mae(bundle: ModelBundle, samples: Sequence[EpisodeSample]) -> float:
    return mean(
        abs(_p50(bundle, sample) - sample.duration_minutes)
        for sample in samples
    )


def _p50(bundle: ModelBundle, sample: EpisodeSample) -> float:
    conditions = sample.conditions
    pair, _ = bundle.pair_for(set_key(conditions.running_set))
    if pair.duration_forest is None:
        raise CandidateNotComparable("工件没有非零时长拟合结果")
    row = build_row(conditions, units=bundle.units, timezone=bundle.timezone)
    known = instant_compliance(
        conditions, units=bundle.units, timezone=bundle.timezone
    )
    return predict_mixture(pair, row, known_compliance=known).p50
