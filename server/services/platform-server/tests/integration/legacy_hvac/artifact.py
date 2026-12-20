"""提供历史空调模型工件的封存、校验与混合分布预测能力。"""

import hashlib
import pickle
from collections.abc import Sequence
from dataclasses import dataclass

from integration.legacy_hvac.estimators import (
    DurationForest,
    ZeroClassifier,
    sklearn_version,
)
from platform_server.apps.hvac.rooms import RoomUnit

FORMAT_VERSION = 5  # 模型工件序列化格式版本
QUANTILE_LEVELS = (0.1, 0.5, 0.9)  # 对外输出的分位水平


@dataclass(frozen=True)
class StagePair:
    """封装瞬时达标分类与条件时长预测组成的模型对。"""

    zero_classifier: ZeroClassifier
    duration_forest: DurationForest | None

    def supports_start(self, known_compliance: float | None) -> bool:
        """判断当前模型对是否支持给定达标状态的预测。

        Args: known_compliance。
        """
        return known_compliance == 1.0 or self.duration_forest is not None


class ArtifactRejected(Exception):
    """表示模型工件未通过加载校验的异常。"""


@dataclass(frozen=True)
class ModelBundle:
    """封装单次训练产出的共用模型、专属子模型及配置快照。"""

    feature_version: int
    feature_names: tuple[str, ...]
    units: tuple[RoomUnit, ...]
    timezone: str
    half_life_days: float
    pooled: StagePair
    by_set: dict[str, StagePair]

    @property
    def serials(self) -> tuple[str, ...]:
        """返回训练时包含的机组序列号元组。"""
        return tuple(unit.serial for unit in self.units)

    def pair_for(
        self, set_key: str, *, known_compliance: float | None = None
    ) -> tuple[StagePair, bool]:
        """选择指定机组组合对应的预测模型对。

        Args: set_key, known_compliance。
        """
        found = self.by_set.get(set_key)
        if found is not None and found.supports_start(known_compliance):
            return found, True
        return self.pooled, False


@dataclass(frozen=True)
class SealedArtifact:
    """表示可持久化的已封存模型工件。"""

    payload: bytes
    digest: str
    format_version: int
    sklearn_version: str


def seal(bundle: ModelBundle) -> SealedArtifact:
    """将模型包封存为带校验信息的工件。

    Args: bundle。
    """
    payload = pickle.dumps(bundle, protocol=5)
    return SealedArtifact(
        payload=payload,
        digest=hashlib.sha256(payload).hexdigest(),
        format_version=FORMAT_VERSION,
        sklearn_version=sklearn_version(),
    )


def load(
    payload: bytes,
    *,
    digest: str,
    format_version: int,
    trained_sklearn_version: str,
) -> ModelBundle:
    """校验并反序列化已封存的模型工件。

    Args: payload, digest, format_version, trained_sklearn_version。
    """
    if hashlib.sha256(payload).hexdigest() != digest:
        raise ArtifactRejected("工件与摘要不符（存储损坏或被改动），需重训")
    if format_version != FORMAT_VERSION:
        raise ArtifactRejected(
            f"工件格式 v{format_version} 不被当前代码（v{FORMAT_VERSION}）"
            "支持，需重训"
        )
    if _minor(trained_sklearn_version) != _minor(sklearn_version()):
        raise ArtifactRejected(
            f"工件由 sklearn {trained_sklearn_version} 训练，当前是 "
            f"{sklearn_version()}，跨版本反序列化不可信，需重训"
        )
    bundle = pickle.loads(payload)  # noqa: S301  # 仅加载已校验的内部工件
    if not isinstance(bundle, ModelBundle):
        raise ArtifactRejected("工件反序列化出的不是模型，需重训")
    return bundle


@dataclass(frozen=True)
class MixturePrediction:
    """表示单次混合分布预测的达标概率与分位结果。"""

    instant_probability: float
    p10: float
    p50: float
    p90: float


def predict_mixture(
    pair: StagePair, row: list[float], *, known_compliance: float | None = None
) -> MixturePrediction:
    """预测单行样本的瞬时达标概率与达标时长分位。

    Args: pair, row, known_compliance。
    """
    return predict_mixture_many(
        pair, [row], known_compliance=[known_compliance]
    )[0]


def predict_mixture_many(
    pair: StagePair,
    rows: Sequence[list[float]],
    *,
    known_compliance: Sequence[float | None],
) -> list[MixturePrediction]:
    """批量预测样本的瞬时达标概率与达标时长分位。

    Args: pair, rows, known_compliance。
    """
    unknown = [
        row
        for row, fact in zip(rows, known_compliance, strict=True)
        if fact is None
    ]
    guessed = iter(pair.zero_classifier.proba_zero_many(unknown))
    p_zeros = [
        fact if fact is not None else next(guessed) for fact in known_compliance
    ]
    positives = [_positive_levels(p_zero) for p_zero in p_zeros]
    minutes = _conditional_minutes(pair, rows, positives)
    return [
        _mixture(p_zero, positive, found)
        for p_zero, positive, found in zip(
            p_zeros, positives, minutes, strict=True
        )
    ]


def _conditional_minutes(
    pair: StagePair,
    rows: Sequence[list[float]],
    positives: Sequence[list[tuple[float, float]]],
) -> list[list[float]]:
    """计算各样本非零分位对应的条件时长。

    Args: pair, rows, positives。
    """
    found = [[0.0] * len(positive) for positive in positives]
    if pair.duration_forest is None:
        return found
    asked = [at for at, positive in enumerate(positives) if positive]
    raw = pair.duration_forest.quantiles_many(
        [rows[at] for at in asked],
        [[adjusted for _, adjusted in positives[at]] for at in asked],
    )
    for at, values in zip(asked, raw, strict=True):
        found[at] = values
    return found


def _positive_levels(p_zero: float) -> list[tuple[float, float]]:
    """计算超出零概率段的分位水平及条件分位水平。

    Args: p_zero。
    """
    return [
        (level, (level - p_zero) / (1.0 - p_zero))
        for level in QUANTILE_LEVELS
        if level > p_zero and p_zero < 1.0
    ]


def _mixture(
    p_zero: float,
    positive: list[tuple[float, float]],
    minutes: list[float],
) -> MixturePrediction:
    """组合单行样本的零概率与条件时长分位结果。

    Args: p_zero, positive, minutes。
    """
    found = dict.fromkeys(QUANTILE_LEVELS, 0.0)
    for (level, _), value in zip(positive, minutes, strict=True):
        found[level] = max(0.0, value)
    ordered = sorted(found[level] for level in QUANTILE_LEVELS)
    return MixturePrediction(
        instant_probability=p_zero,
        p10=ordered[0],
        p50=ordered[1],
        p90=ordered[2],
    )


def predict_quantiles(
    pair: StagePair, row: list[float], *, known_compliance: float | None = None
) -> tuple[float, float, float]:
    """预测单行样本的达标时长三分位。

    Args: pair, row, known_compliance。
    """
    found = predict_mixture(pair, row, known_compliance=known_compliance)
    return (found.p10, found.p50, found.p90)


def _minor(version: str) -> str:
    """提取版本号的主次版本段。

    Args: version。
    """
    return ".".join(version.split(".")[:2])
