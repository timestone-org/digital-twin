"""统计与机器学习估计器封装，对外提供统一的拟合与预测接口。"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal, cast

import numpy as np
from sklearn.decomposition import PCA
from sklearn.ensemble import (
    GradientBoostingRegressor,
    RandomForestRegressor,
)
from sklearn.linear_model import (
    LinearRegression,
    LogisticRegression,
    Ridge,
)

from platform_server.apps.modeling.operators.base import OperatorError

type Regularization = Literal["none", "ridge"]

_BINARY_CLASSES = 2  # 二分类目标类别数

type TreeKind = Literal["forest", "gbdt"]
_GBDT_DEPTH = 3  # 梯度提升树默认最大深度
_EXP_LIMIT = 700.0  # 指数计算安全夹紧上限


class LeastSquares:
    """线性回归估计器，支持可选岭正则化。"""

    def __init__(
        self,
        *,
        use_intercept: bool,
        regularization: Regularization = "none",
        ridge_alpha: float = 0.0,
    ) -> None:
        """初始化线性回归估计器。

        Args: use_intercept, regularization, ridge_alpha。
        """
        self._use_intercept = use_intercept
        self._regularization = regularization
        self._ridge_alpha = ridge_alpha
        self._coef: list[float] = []
        self._intercept = 0.0

    def fit(
        self, rows: Sequence[Sequence[float]], target: Sequence[float]
    ) -> None:
        """在给定样本上拟合线性回归参数。Args: rows, target。"""
        if not rows:
            raise OperatorError("训练集一行都没有，拟合不出模型")
        if self._regularization == "ridge":
            self._coef, self._intercept = _ridge_solution(
                rows,
                target,
                use_intercept=self._use_intercept,
                alpha=self._ridge_alpha,
            )
            return
        self._coef, self._intercept = _ordinary_solution(
            rows, target, use_intercept=self._use_intercept
        )

    @property
    def coef(self) -> list[float]:
        """返回各特征的拟合系数。"""
        return list(self._coef)

    @property
    def intercept(self) -> float:
        """返回模型截距。"""
        return self._intercept


def _ordinary_solution(
    rows: Sequence[Sequence[float]],
    target: Sequence[float],
    *,
    use_intercept: bool,
) -> tuple[list[float], float]:
    """计算普通最小二乘回归的系数与截距。Args: rows, target, use_intercept。"""
    estimator = LinearRegression(fit_intercept=use_intercept)
    # pyright: ignore 的理由 —— 线性回归的 fit 在 sklearn 类型面上部分未知
    estimator.fit(  # pyright: ignore[reportUnknownMemberType]
        np.asarray(rows, dtype=float),
        np.asarray(target, dtype=float),
    )
    # pyright: ignore 的理由 —— coef_ / intercept_ 在类型面上部分未知
    raw_coef = cast(
        "Sequence[float]",
        estimator.coef_,  # pyright: ignore[reportUnknownMemberType]
    )
    raw_intercept = cast(
        "float",
        estimator.intercept_,  # pyright: ignore[reportUnknownMemberType]
    )
    return _flattened(raw_coef, raw_intercept)


def _ridge_solution(
    rows: Sequence[Sequence[float]],
    target: Sequence[float],
    *,
    use_intercept: bool,
    alpha: float,
) -> tuple[list[float], float]:
    """计算岭回归的系数与截距。Args: rows, target, use_intercept, alpha。"""
    estimator = Ridge(alpha=alpha, fit_intercept=use_intercept)
    # pyright: ignore 的理由 —— 岭回归的 fit 在 sklearn 类型面上部分未知
    estimator.fit(  # pyright: ignore[reportUnknownMemberType]
        np.asarray(rows, dtype=float),
        np.asarray(target, dtype=float),
    )
    # pyright: ignore 的理由 —— coef_ / intercept_ 在类型面上部分未知
    raw_coef = cast(
        "Sequence[float]",
        estimator.coef_,  # pyright: ignore[reportUnknownMemberType]
    )
    raw_intercept = cast(
        "float",
        estimator.intercept_,  # pyright: ignore[reportUnknownMemberType]
    )
    return _flattened(raw_coef, raw_intercept)


def _flattened(
    raw_coef: Sequence[float], raw_intercept: float
) -> tuple[list[float], float]:
    """将系数与截距规范化为浮点数列表和浮点数。

    Args: raw_coef, raw_intercept。
    """
    flat = np.asarray(raw_coef, dtype=float).reshape(-1)
    return (
        [float(flat[index]) for index in range(flat.size)],
        float(raw_intercept),
    )


class BinaryLogit:
    """二分类逻辑回归估计器。"""

    def __init__(self, *, use_intercept: bool, regularization_strength: float):
        """初始化二分类逻辑回归估计器。

        Args: use_intercept, regularization_strength。
        """
        self._use_intercept = use_intercept
        self._strength = regularization_strength
        self._coef: list[float] = []
        self._intercept = 0.0
        self._classes: list[float] = []
        self._n_iter: int | None = None
        self._max_iter = 0

    def fit(
        self, rows: Sequence[Sequence[float]], target: Sequence[float]
    ) -> None:
        """在给定样本上拟合二分类模型。Args: rows, target。"""
        if not rows:
            raise OperatorError("训练集一行都没有，拟合不出模型")
        classes = sorted({float(value) for value in target})
        if len(classes) != _BINARY_CLASSES:
            raise OperatorError(
                f"逻辑回归只做两类，目标列上有 {len(classes)} 个不同取值。"
                "请先把它归成两类，或换一个分类算法"
            )
        self._classes = classes
        encoded = np.asarray(
            [1 if float(value) == classes[1] else 0 for value in target],
            dtype=int,
        )
        estimator = LogisticRegression(
            fit_intercept=self._use_intercept, C=self._strength
        )
        # pyright: ignore 的理由 —— 逻辑回归的 fit 在 sklearn 类型面上部分未知
        estimator.fit(  # pyright: ignore[reportUnknownMemberType]
            np.asarray(rows, dtype=float),
            encoded,
        )
        # pyright: ignore 的理由 —— coef_ / intercept_ 在类型面上部分未知
        raw_coef = cast(
            "Sequence[Sequence[float]]",
            estimator.coef_,  # pyright: ignore[reportUnknownMemberType]
        )
        raw_intercept = cast(
            "Sequence[float]",
            estimator.intercept_,  # pyright: ignore[reportUnknownMemberType]
        )
        flat = np.asarray(raw_coef, dtype=float).reshape(-1)
        self._coef, self._intercept = _flattened(
            [float(flat[index]) for index in range(flat.size)],
            float(np.asarray(raw_intercept, dtype=float).reshape(-1)[0]),
        )
        self._n_iter = _rounds_of(estimator)
        self._max_iter = int(estimator.max_iter)

    @property
    def coef(self) -> list[float]:
        """返回各特征的拟合系数。"""
        return list(self._coef)

    @property
    def intercept(self) -> float:
        """返回模型截距。"""
        return self._intercept

    @property
    def classes(self) -> list[float]:
        """返回升序排列的两个目标类目。"""
        return list(self._classes)

    @property
    def n_iter(self) -> int | None:
        """返回实际迭代轮数，未拟合时为空。"""
        return self._n_iter

    @property
    def max_iter(self) -> int:
        """返回估计器配置的最大迭代轮数。"""
        return self._max_iter


def _rounds_of(estimator: LogisticRegression) -> int | None:
    """读取估计器的实际迭代轮数，缺失时返回空。Args: estimator。"""
    # pyright: ignore 的理由 —— n_iter_ 在 sklearn 类型面上部分未知
    raw = cast(
        "Sequence[int]",
        estimator.n_iter_,  # pyright: ignore[reportUnknownMemberType]
    )
    flat = np.asarray(raw, dtype=int).reshape(-1)
    return int(flat[0]) if flat.size else None


def logistic_probability(
    coef: Sequence[float], intercept: float, row: Sequence[float]
) -> float:
    """计算单行样本属于正类的概率。Args: coef, intercept, row。"""
    linear = intercept + sum(
        weight * value for weight, value in zip(coef, row, strict=True)
    )
    clamped = min(max(linear, -_EXP_LIMIT), _EXP_LIMIT)
    return 1.0 / (1.0 + math.exp(-clamped))


class PrincipalComponents:
    """主成分分析估计器，提取数据的正交主成分轴。"""

    def __init__(self, *, n_components: int) -> None:
        """初始化主成分分析估计器。Args: n_components。"""
        self._n_components = n_components
        self._mean: list[float] = []
        self._components: list[list[float]] = []
        self._explained: list[float] = []

    def fit(self, rows: Sequence[Sequence[float]]) -> None:
        """在给定样本上拟合主成分参数。Args: rows。"""
        if not rows:
            raise OperatorError("训练集一行都没有，拟合不出主成分")
        width = len(rows[0])
        limit = min(len(rows), width)
        if self._n_components > limit:
            raise OperatorError(
                f"要 {self._n_components} 个主成分，而这份数据最多给得出 "
                f"{limit} 个（行数与列数的较小者）"
            )
        estimator = PCA(n_components=self._n_components)
        with np.errstate(divide="ignore", invalid="ignore"):
            # pyright: ignore 的理由 —— 主成分的 fit 在 sklearn 类型面上部分未知
            estimator.fit(  # pyright: ignore[reportUnknownMemberType]
                np.asarray(rows, dtype=float)
            )
        # pyright: ignore 的理由 —— mean_ / components_ 在类型面上部分未知
        raw_mean = cast(
            "Sequence[float]",
            estimator.mean_,  # pyright: ignore[reportUnknownMemberType]
        )
        raw_axes = cast(
            "Sequence[Sequence[float]]",
            estimator.components_,  # pyright: ignore[reportUnknownMemberType]
        )
        # pyright: ignore 的理由 —— explained_variance_ratio_ 在类型面上部分未知
        raw_ratio = cast(
            "Sequence[float]",
            estimator.explained_variance_ratio_,  # pyright: ignore[reportUnknownMemberType]
        )
        mean = np.asarray(raw_mean, dtype=float).reshape(-1)
        axes = np.asarray(raw_axes, dtype=float)
        ratio = np.asarray(raw_ratio, dtype=float).reshape(-1)
        self._mean = [float(mean[index]) for index in range(mean.size)]
        self._components = [
            [float(axes[row][col]) for col in range(axes.shape[1])]
            for row in range(axes.shape[0])
        ]
        raw_explained = [float(ratio[seat]) for seat in range(ratio.size)]
        self._explained = (
            raw_explained
            if all(math.isfinite(value) for value in raw_explained)
            else []
        )

    @property
    def mean(self) -> list[float]:
        """返回各列中心均值。"""
        return list(self._mean)

    @property
    def components(self) -> list[list[float]]:
        """返回各主成分轴权重。"""
        return [list(row) for row in self._components]

    @property
    def explained(self) -> list[float]:
        """返回各主成分的方差解释比例。"""
        return list(self._explained)


def projected(
    mean: Sequence[float],
    components: Sequence[Sequence[float]],
    row: Sequence[float],
) -> list[float]:
    """将单行样本投影到主成分轴。Args: mean, components, row。"""
    centered = [value - center for value, center in zip(row, mean, strict=True)]
    return [
        sum(
            weight * value for weight, value in zip(axis, centered, strict=True)
        )
        for axis in components
    ]


@dataclass(frozen=True)
class EnsembleShape:
    """树集成模型的结构概况。"""

    count: int
    depth: int | None
    leaves: int | None


class TreeEnsemble:
    """树集成回归估计器，支持随机森林与梯度提升树。"""

    def __init__(
        self,
        *,
        kind: TreeKind,
        n_estimators: int,
        max_depth: int | None,
        random_state: int,
    ) -> None:
        """初始化树集成估计器。

        Args: kind, n_estimators, max_depth, random_state。
        """
        self._estimator = _tree_estimator(
            kind=kind,
            n_estimators=n_estimators,
            max_depth=max_depth,
            random_state=random_state,
        )
        self._feature_count = 0

    def fit(
        self, rows: Sequence[Sequence[float]], target: Sequence[float]
    ) -> None:
        """在给定样本上拟合树集成模型。Args: rows, target。"""
        if not rows:
            raise OperatorError("训练集一行都没有，拟合不出模型")
        self._feature_count = len(rows[0])
        # pyright: ignore 的理由 —— 集成模型的 fit 在 sklearn 类型面上部分未知
        self._estimator.fit(  # pyright: ignore[reportUnknownMemberType]
            np.asarray(rows, dtype=float),
            np.asarray(target, dtype=float),
        )

    def predict(self, rows: Sequence[Sequence[float]]) -> list[float]:
        """对一批样本执行预测。Args: rows。"""
        if not rows:
            return []
        if len(rows[0]) != self._feature_count:
            raise OperatorError(
                f"这个模型要 {self._feature_count} 列，"
                f"这里给了 {len(rows[0])} 列"
            )
        # pyright: ignore 的理由 —— predict 的返回在类型面上部分未知
        raw = cast(
            "Sequence[float]",
            self._estimator.predict(  # pyright: ignore[reportUnknownMemberType]
                np.asarray(rows, dtype=float)
            ),
        )
        flat = np.asarray(raw, dtype=float).reshape(-1)
        return [float(flat[index]) for index in range(flat.size)]

    def adopt(self, estimator: object, *, feature_count: int) -> None:
        """加载恢复的估计器对象并记录特征数。Args: estimator, feature_count。"""
        if not callable(getattr(estimator, "predict", None)):
            raise OperatorError("产物里那个东西不是一个能预测的模型")
        self._estimator = cast("Any", estimator)
        self._feature_count = feature_count

    @property
    def estimator(self) -> object:
        """返回用于封存的底层估计器对象。"""
        return self._estimator

    @property
    def importances(self) -> list[float]:
        """返回各特征的重要性权重。"""
        # pyright: ignore 的理由 —— feature_importances_ 在类型面上部分未知
        raw = cast(
            "Sequence[float]",
            self._estimator.feature_importances_,  # pyright: ignore[reportUnknownMemberType]
        )
        flat = np.asarray(raw, dtype=float).reshape(-1)
        return [float(flat[index]) for index in range(flat.size)]

    @property
    def shape(self) -> EnsembleShape:
        """返回集成的树数量、最大深度与总叶子数。"""
        members = _member_trees(self._estimator)
        if not members:
            return EnsembleShape(count=0, depth=None, leaves=None)
        return EnsembleShape(
            count=len(members),
            depth=max(int(item.max_depth) for item in members),
            leaves=sum(int(item.n_leaves) for item in members),
        )


def _member_trees(estimator: object) -> list[Any]:
    """提取树集成中的成员树对象列表。Args: estimator。"""
    members: Any | None = getattr(estimator, "estimators_", None)
    if members is None:
        return []
    flat: Any = np.asarray(members, dtype=object).reshape(-1)
    made: list[Any] = []
    for item in flat:
        inner: Any | None = getattr(item, "tree_", None)
        if inner is not None:
            made.append(inner)
    return made


def _tree_estimator(
    *,
    kind: TreeKind,
    n_estimators: int,
    max_depth: int | None,
    random_state: int,
) -> Any:
    """按类型构造树集成估计器。

    Args: kind, n_estimators, max_depth, random_state。
    """
    if kind == "gbdt":
        return GradientBoostingRegressor(
            n_estimators=n_estimators,
            max_depth=max_depth or _GBDT_DEPTH,
            random_state=random_state,
        )
    return RandomForestRegressor(
        n_estimators=n_estimators,
        max_depth=max_depth,
        random_state=random_state,
        n_jobs=1,
    )
