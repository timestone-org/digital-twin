"""提供组合专属模型与房间共用模型的训练及前向验证评估能力。"""

import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime

from integration.legacy_hvac.artifact import (
    MixturePrediction,
    ModelBundle,
    SealedArtifact,
    StagePair,
    predict_mixture_many,
    seal,
)
from integration.legacy_hvac.estimators import (
    DurationForest,
    ZeroClassifier,
)
from platform_server.apps.hvac.modeling.curation import (
    MAX_NORMAL_DURATION_MINUTES,
    curate,
)
from platform_server.apps.hvac.modeling.evaluation import (
    OofPrediction,
    set_key,
)
from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    EpisodeSample,
    build_row,
    feature_names,
    instant_compliance,
    prediction_conditions,
)
from platform_server.apps.hvac.rooms import RoomUnit

MIN_SAMPLES = 30  # 可用样本最小训练阈值
FOLD_COUNT = 5  # 前向验证折数
_MIN_FOLDS = 2  # 切折所需最小折数
_MIN_FOLD_SAMPLES = 2  # 切折所需最小样本数
_SECONDS_PER_DAY = 86400.0  # 每日秒数


def time_fold_ids(count: int, folds: int) -> list[int]:
    """按时间顺序将样本划分为连续折并返回每条样本的折号。

    Args: count, folds。
    """
    if folds < _MIN_FOLDS:
        raise ValueError("折数至少是 2")
    if count < _MIN_FOLD_SAMPLES:
        raise ValueError("样本至少要 2 条才能切折")
    actual = min(folds, count)
    base, extra = divmod(count, actual)
    ids: list[int] = []
    for fold in range(actual):
        length = base + (1 if fold < extra else 0)
        ids.extend([fold] * length)
    return ids


def decay_weights(
    started_ats: Sequence[datetime], *, half_life_days: float
) -> list[float]:
    """按指定半衰期计算各样本的时间衰减权重。

    Args: started_ats, half_life_days。
    """
    if half_life_days <= 0:
        raise ValueError("半衰期必须是正数")
    if not started_ats:
        return []
    newest = max(started_ats)
    return [
        0.5
        ** (
            (newest - moment).total_seconds()
            / _SECONDS_PER_DAY
            / half_life_days
        )
        for moment in started_ats
    ]


def build_matrix(
    samples: Sequence[EpisodeSample],
    *,
    units: Sequence[RoomUnit],
    timezone: str,
) -> list[list[float]]:
    """按输入顺序批量构造事件样本的特征矩阵。

    Args: samples, units, timezone。
    """
    return [
        build_row(sample.conditions, units=units, timezone=timezone)
        for sample in samples
    ]


class InsufficientSamples(Exception):
    """表示可用样本不足以执行训练的异常。"""

    def __init__(self, got: int, overlong_episode_count: int = 0) -> None:
        """初始化样本不足异常及其统计信息。

        Args: got, overlong_episode_count。
        """
        excluded = (
            f"（已按 {MAX_NORMAL_DURATION_MINUTES} 分钟正常工况上限排除"
            f" {overlong_episode_count} 条长时长事件）"
            if overlong_episode_count
            else ""
        )
        super().__init__(
            f"可用事件只有 {got} 条，少于下限 {MIN_SAMPLES} 条，"
            f"不训练{excluded}"
        )
        self.got = got
        self.overlong_episode_count = overlong_episode_count

    def __reduce__(self) -> tuple[type["InsufficientSamples"], tuple[int, int]]:
        """支持按原始样本计数重建异常对象。"""
        return (InsufficientSamples, (self.got, self.overlong_episode_count))


@dataclass(frozen=True)
class _Prepared:
    """排好序的训练数据：样本、特征矩阵、目标与权重。"""

    ordered: Sequence[EpisodeSample]
    matrix: list[list[float]]
    validation_matrix: list[list[float]]
    targets: list[float]
    weights: list[float]
    compliance: list[float | None]


@dataclass(frozen=True)
class TrainedModel:
    """描述单次训练产出的封存模型及前向验证结果。"""

    artifact: SealedArtifact
    oof: tuple[OofPrediction, ...]
    sample_count: int
    contradictory_count: int
    unexplained_zero_count: int
    overlong_episode_count: int


def train(
    samples: Sequence[EpisodeSample],
    *,
    units: Sequence[RoomUnit],
    timezone: str,
    half_life_days: float,
    serving_sets: Sequence[Sequence[str]] = (),
) -> TrainedModel:
    """筛选正常工况样本并训练组合专属与共用模型，返回前向验证结果。

    Args: samples, units, timezone, half_life_days, serving_sets。
    """
    curated = curate(samples, units=units, timezone=timezone)
    if len(curated.kept) < MIN_SAMPLES:
        raise InsufficientSamples(
            len(curated.kept), curated.overlong_episode_count
        )
    prepared = _prepare(
        curated.kept,
        units=units,
        timezone=timezone,
        half_life_days=half_life_days,
    )
    ordered = prepared.ordered
    rows_by_set = _rows_by_set(ordered, serving_sets)
    oof = _out_of_fold(prepared, rows_by_set)
    bundle = ModelBundle(
        feature_version=FEATURE_VERSION,
        feature_names=feature_names(units),
        units=tuple(units),
        timezone=timezone,
        half_life_days=half_life_days,
        pooled=_fit_pair(prepared, range(len(ordered))),
        by_set={
            key: _fit_pair(prepared, rows) for key, rows in rows_by_set.items()
        },
    )
    return TrainedModel(
        artifact=seal(bundle),
        oof=tuple(oof),
        sample_count=len(ordered),
        contradictory_count=curated.contradictory_count,
        unexplained_zero_count=curated.unexplained_zero_count,
        overlong_episode_count=curated.overlong_episode_count,
    )


def _prepare(
    kept: Sequence[EpisodeSample],
    *,
    units: Sequence[RoomUnit],
    timezone: str,
    half_life_days: float,
) -> _Prepared:
    """按时刻升序排好，算出特征矩阵、目标与时间衰减权重。

    Args: kept, units, timezone, half_life_days。
    """
    ordered = sorted(kept, key=lambda sample: sample.conditions.started_at)
    fitting = [
        replace(
            sample,
            conditions=prediction_conditions(
                sample.conditions, should_keep_idle=True
            ),
        )
        for sample in ordered
    ]
    validation = [
        replace(
            sample, conditions=replace(sample.conditions, idle_minutes=None)
        )
        for sample in fitting
    ]
    return _Prepared(
        ordered=ordered,
        matrix=build_matrix(fitting, units=units, timezone=timezone),
        validation_matrix=build_matrix(
            validation, units=units, timezone=timezone
        ),
        targets=[float(sample.duration_minutes) for sample in ordered],
        weights=decay_weights(
            [sample.conditions.started_at for sample in ordered],
            half_life_days=half_life_days,
        ),
        compliance=[
            instant_compliance(
                sample.conditions, units=units, timezone=timezone
            )
            for sample in validation
        ],
    )


def _rows_by_set(
    ordered: Sequence[EpisodeSample],
    serving_sets: Sequence[Sequence[str]],
) -> dict[str, list[int]]:
    """每个服务组合各自的样本行号；攒不够 `MIN_SAMPLES` 的组合不出子模型。

    Args: ordered, serving_sets。
    """
    wanted = {set_key(serving) for serving in serving_sets}
    found: dict[str, list[int]] = {key: [] for key in wanted}
    for at, sample in enumerate(ordered):
        key = set_key(sample.conditions.running_set)
        if key in found:
            found[key].append(at)
    return {
        key: rows for key, rows in found.items() if len(rows) >= MIN_SAMPLES
    }


def _fit_pair(prepared: "_Prepared", rows: Sequence[int]) -> StagePair:
    """构建按指定样本行拟合的零膨胀与时长预测模型对。

    Args: prepared, rows。
    """
    inputs = _neutralize_blind_columns(
        [list(prepared.matrix[row]) for row in rows]
    )
    answers = [prepared.targets[row] for row in rows]
    picked = [prepared.weights[row] for row in rows]
    classifier = ZeroClassifier()
    classifier.fit(
        inputs, [minutes == 0 for minutes in answers], sample_weight=picked
    )
    return StagePair(
        zero_classifier=classifier,
        duration_forest=_fit_duration(inputs, answers, picked),
    )


def _fit_duration(
    inputs: list[list[float]],
    answers: list[float],
    picked: list[float],
) -> DurationForest | None:
    """只用正时长拟合条件分布。Args: inputs, answers, picked。"""
    positive = [at for at, minutes in enumerate(answers) if minutes > 0]
    if not positive:
        return None
    forest = DurationForest()
    forest.fit(
        [inputs[at] for at in positive],
        [answers[at] for at in positive],
        sample_weight=[picked[at] for at in positive],
    )
    return forest


def _neutralize_blind_columns(
    rows: list[list[float]],
) -> list[list[float]]:
    """将完全缺失的特征列替换为零值以便完成拟合。

    Args: rows。
    """
    if not rows:
        return rows
    for column in range(len(rows[0])):
        if all(math.isnan(row[column]) for row in rows):
            for row in rows:
                row[column] = 0.0
    return rows


def _out_of_fold(
    prepared: "_Prepared", rows_by_set: dict[str, list[int]]
) -> list[OofPrediction]:
    """扩展训练窗评估，仅使用验证时刻之前的数据。

    Args: prepared, rows_by_set。
    """
    ids = time_fold_ids(len(prepared.ordered), FOLD_COUNT + 1)
    found: list[OofPrediction] = []
    for fold in sorted(set(ids))[1:]:
        held = [at for at, id_ in enumerate(ids) if id_ == fold]
        used = [at for at, id_ in enumerate(ids) if id_ < fold]
        pooled = _fit_pair(prepared, used)
        pairs = {
            key: _fit_pair(prepared, past)
            for key, rows in rows_by_set.items()
            if len(past := [at for at in rows if at < held[0]]) >= MIN_SAMPLES
        }
        found.extend(_fold_predictions(prepared, held, (pooled, pairs), fold))
    return found


def _fold_predictions(
    prepared: "_Prepared",
    held: Sequence[int],
    models: tuple[StagePair, dict[str, StagePair]],
    fold: int,
) -> list[OofPrediction]:
    """按该折历史样本量选择专属或共用模型。

    Args: prepared, held, models, fold。
    """
    pooled, pairs = models
    groups: dict[str | None, list[int]] = {}
    for row in held:
        key = set_key(prepared.ordered[row].conditions.running_set)
        pair = pairs.get(key)
        dedicated = pair is not None and pair.supports_start(
            prepared.compliance[row]
        )
        groups.setdefault(key if dedicated else None, []).append(row)
    predicted: dict[int, MixturePrediction] = {}
    for key, rows in groups.items():
        pair = pooled if key is None else pairs[key]
        batch = predict_mixture_many(
            pair,
            [prepared.validation_matrix[row] for row in rows],
            known_compliance=[prepared.compliance[row] for row in rows],
        )
        predicted.update(zip(rows, batch, strict=True))
    return [_oof_row(prepared, row, predicted[row], fold) for row in held]


def _oof_row(
    prepared: "_Prepared", row: int, found: MixturePrediction, fold: int
) -> OofPrediction:
    """一条折外预测。

    Args: prepared, row, found, fold。
    """
    conditions = prepared.ordered[row].conditions
    return OofPrediction(
        started_at=conditions.started_at,
        running_set=conditions.running_set,
        actual_minutes=int(prepared.targets[row]),
        p10=found.p10,
        p50=found.p50,
        p90=found.p90,
        fold=fold,
    )
