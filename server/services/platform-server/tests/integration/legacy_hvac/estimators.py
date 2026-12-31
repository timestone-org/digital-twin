"""提供空调历史模型使用的分类与回归估计器封装。"""

from collections.abc import Sequence
from typing import cast

import numpy as np
from sklearn import __version__ as _installed_sklearn_version
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor

_TREES = 300  # 随机森林树数量
_MIN_LEAF = 2  # 叶节点最小样本数
_MAX_FEATURES = 0.5  # 回归树单次切分特征比例


class ZeroClassifier:
    """预测开机是否瞬时达标的分类器封装。"""

    def __init__(self) -> None:
        """初始化瞬时达标分类器。"""
        self._forest = RandomForestClassifier(
            n_estimators=_TREES,
            min_samples_leaf=_MIN_LEAF,
            random_state=0,
            n_jobs=1,
        )
        self._only_class: bool | None = None

    def fit(
        self,
        rows: Sequence[Sequence[float]],
        is_zero: Sequence[bool],
        sample_weight: Sequence[float],
    ) -> None:
        """使用样本与权重拟合分类器。

        Args: rows, is_zero, sample_weight。
        """
        found = set(is_zero)
        if len(found) == 1:
            self._only_class = found.pop()
            return
        self._forest.fit(  # pyright: ignore[reportUnknownMemberType]  # 缺类型
            np.asarray(rows, dtype=float),
            np.asarray(is_zero),
            sample_weight=np.asarray(sample_weight, dtype=float),
        )

    def export_state(self) -> bool | RandomForestClassifier:
        """导出分类器内部状态供工件持久化。"""
        return self._forest if self._only_class is None else self._only_class

    @classmethod
    def from_state(
        cls, state: bool | RandomForestClassifier
    ) -> "ZeroClassifier":
        """从持久化状态恢复分类器实例。Args: state。"""
        model = cls()
        if isinstance(state, bool):
            model._only_class = state
        else:
            model._forest = state
        return model

    def proba_zero(self, row: Sequence[float]) -> float:
        """预测单行样本瞬时达标的概率。

        Args: row。
        """
        return self.proba_zero_many([row])[0]

    def proba_zero_many(self, rows: Sequence[Sequence[float]]) -> list[float]:
        """批量预测样本瞬时达标的概率。

        Args: rows。
        """
        if not rows:
            return []
        if self._only_class is not None:
            return [1.0 if self._only_class else 0.0] * len(rows)
        classes = cast(
            list[bool],
            self._forest.classes_.tolist(),  # pyright: ignore[reportUnknownMemberType, reportAttributeAccessIssue]  # 缺类型
        )
        at = classes.index(True)
        proba = cast(
            "np.ndarray[tuple[int, int], np.dtype[np.float64]]",
            self._forest.predict_proba(  # pyright: ignore[reportUnknownMemberType]  # 缺类型
                np.asarray(rows, dtype=float)
            ),
        )
        return [float(value) for value in proba[:, at]]


class DurationForest:
    """预测非瞬时达标工况所需时长的回归器封装。"""

    def __init__(self) -> None:
        """初始化时长分位回归器。"""
        self._forest = RandomForestRegressor(
            n_estimators=_TREES,
            min_samples_leaf=_MIN_LEAF,
            max_features=_MAX_FEATURES,
            random_state=0,
            n_jobs=1,
        )

    def fit(
        self,
        rows: Sequence[Sequence[float]],
        minutes: Sequence[float],
        sample_weight: Sequence[float],
    ) -> None:
        """使用样本与权重拟合条件时长模型。

        Args: rows, minutes, sample_weight。
        """
        self._forest.fit(  # pyright: ignore[reportUnknownMemberType]  # 缺类型
            np.asarray(rows, dtype=float),
            np.log1p(np.asarray(minutes, dtype=float)),
            sample_weight=np.asarray(sample_weight, dtype=float),
        )

    def export_state(self) -> RandomForestRegressor:
        """导出回归器内部状态供工件持久化。"""
        return self._forest

    @classmethod
    def from_state(cls, state: RandomForestRegressor) -> "DurationForest":
        """从持久化状态恢复回归器实例。Args: state。"""
        model = cls()
        model._forest = state
        return model

    def quantiles_at(
        self, row: Sequence[float], levels: Sequence[float]
    ) -> list[float]:
        """预测单行样本在指定水平上的条件时长。

        Args: row, levels。
        """
        return self.quantiles_many([row], [levels])[0]

    def quantiles_many(
        self,
        rows: Sequence[Sequence[float]],
        levels: Sequence[Sequence[float]],
    ) -> list[list[float]]:
        """批量预测各样本在指定水平上的条件时长。

        Args: rows, levels。
        """
        if not rows:
            return []
        batch = np.asarray(rows, dtype=float)
        estimators = cast(
            list[RandomForestRegressor],
            self._forest.estimators_,  # pyright: ignore[reportUnknownMemberType]  # 缺类型
        )
        spread = np.stack(
            [_tree_predictions(tree, batch) for tree in estimators]
        )
        return [
            [
                float(np.expm1(np.percentile(spread[:, index], level * 100)))
                for level in row_levels
            ]
            for index, row_levels in enumerate(levels)
        ]


def _tree_predictions(
    tree: RandomForestRegressor,
    batch: "np.ndarray[tuple[int, int], np.dtype[np.float64]]",
) -> "np.ndarray[tuple[int], np.dtype[np.float64]]":
    """计算单棵决策树对批量样本的预测输出。

    Args: tree, batch。
    """
    # pyright: ignore 理由：第三方树预测方法缺少完整类型标注
    return cast(
        "np.ndarray[tuple[int], np.dtype[np.float64]]",
        tree.predict(batch),  # pyright: ignore[reportUnknownMemberType]
    )


def sklearn_version() -> str:
    """返回当前运行环境的依赖库版本标识。"""
    return _installed_sklearn_version
