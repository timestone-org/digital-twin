"""sklearn 边界 —— 无类型的第三方面全部收敛在此，出口只有本模块的包装类。

两段混合模型（docs/AC_MODEL_DESIGN.md §2.1）：分类器答「会不会瞬时达标」，
回归森林答「不瞬时的话要多久」。超参钉死在代码里（ADR-0010）。
⚠ 随机森林自 sklearn 1.4 起原生吃 NaN，缺测特征不必填充。
"""

from collections.abc import Sequence
from typing import cast

import numpy as np
from sklearn import __version__ as _installed_sklearn_version
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor

# 超参由现网数据的折外对比实验选定（AC_MODEL_DESIGN §2.6）：叶子 2 在几十到
# 几百条的组合样本上明显优于 5；时长森林抽一半特征让树间去相关，区间不再虚窄
_TREES = 300
_MIN_LEAF = 2
_MAX_FEATURES = 0.5


class ZeroClassifier:
    """阶段 A：这次开机会不会「一开机就已达标」（时长 0）。"""

    def __init__(self) -> None:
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
        """拟合。⚠ 训练集里只有一类时森林给不出另一类的概率，退化成常量。

        Args: rows, is_zero, sample_weight。
        """
        found = set(is_zero)
        if len(found) == 1:
            self._only_class = found.pop()
            return
        # pyright: ignore 的理由 —— 随机森林的 fit 在 sklearn 类型面上是部分未知
        self._forest.fit(  # pyright: ignore[reportUnknownMemberType]
            np.asarray(rows, dtype=float),
            np.asarray(is_zero),
            sample_weight=np.asarray(sample_weight, dtype=float),
        )

    def export_state(self) -> bool | RandomForestClassifier:
        """工作流二进制工件只保存常数或 sklearn 森林。"""
        return self._forest if self._only_class is None else self._only_class

    @classmethod
    def from_state(
        cls, state: bool | RandomForestClassifier
    ) -> "ZeroClassifier":
        """恢复已训练的分类器。Args: state。"""
        model = cls()
        if isinstance(state, bool):
            model._only_class = state
        else:
            model._forest = state
        return model

    def proba_zero(self, row: Sequence[float]) -> float:
        """这一行「瞬时达标」的概率。

        Args: row。
        """
        return self.proba_zero_many([row])[0]

    def proba_zero_many(self, rows: Sequence[Sequence[float]]) -> list[float]:
        """成批的「瞬时达标」概率，与逐行调用逐位相同。

        Args: rows。
        """
        if not rows:
            return []
        if self._only_class is not None:
            return [1.0 if self._only_class else 0.0] * len(rows)
        # pyright: ignore 的理由 —— classes_/predict_proba 在类型面上部分未知
        classes = cast(
            list[bool],
            self._forest.classes_.tolist(),  # pyright: ignore[reportUnknownMemberType, reportAttributeAccessIssue]
        )
        at = classes.index(True)
        proba = cast(
            "np.ndarray[tuple[int, int], np.dtype[np.float64]]",
            self._forest.predict_proba(  # pyright: ignore[reportUnknownMemberType]
                np.asarray(rows, dtype=float)
            ),
        )
        return [float(value) for value in proba[:, at]]


class DurationForest:
    """阶段 B：不瞬时达标时要多久。log1p 尺度拟合，区间取树间预测的分位。

    ⚠ 只拟合非零样本；起始已达标的零时长由混合入口处理。

    ⚠ 树间分位是实用近似不是完整的分位数回归森林：它量的是模型的不确定，
    偏窄时靠覆盖率指标暴露（页面标出来），不靠假装它是完整区间。
    ⚠ log 尺度是这个类的内部约定：进出都是分钟，调用方不感知；改这个约定
    等于改工件语义，必须动 FORMAT_VERSION。
    """

    def __init__(self) -> None:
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
        """拟合非零时长。时长右偏，log1p 后长尾不再拽着中位跑。

        Args: rows, minutes, sample_weight。
        """
        # pyright: ignore 的理由 —— 随机森林的 fit 在 sklearn 类型面上是部分未知
        self._forest.fit(  # pyright: ignore[reportUnknownMemberType]
            np.asarray(rows, dtype=float),
            np.log1p(np.asarray(minutes, dtype=float)),
            sample_weight=np.asarray(sample_weight, dtype=float),
        )

    def export_state(self) -> RandomForestRegressor:
        """返回已拟合的原生回归森林。"""
        return self._forest

    @classmethod
    def from_state(cls, state: RandomForestRegressor) -> "DurationForest":
        """恢复已训练的时长森林。Args: state。"""
        model = cls()
        model._forest = state
        return model

    def quantiles_at(
        self, row: Sequence[float], levels: Sequence[float]
    ) -> list[float]:
        """一行在若干分位水平上的条件时长（分钟）。

        Args: row, levels（0~1，升序）。
        """
        return self.quantiles_many([row], [levels])[0]

    def quantiles_many(
        self,
        rows: Sequence[Sequence[float]],
        levels: Sequence[Sequence[float]],
    ) -> list[list[float]]:
        """成批的条件时长分位，每行各有自己的分位水平。

        ⚠ 每棵树对整批只调一次 predict：逐行调用时 300 棵树 × 行数次 Python
        调用是折外评估的大头，而数值与逐行完全相同。
        Args: rows, levels（与 rows 一一对应，0~1，升序）。
        """
        if not rows:
            return []
        batch = np.asarray(rows, dtype=float)
        estimators = cast(
            list[RandomForestRegressor],
            self._forest.estimators_,  # pyright: ignore[reportUnknownMemberType]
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
    """一棵树对整批行的预测值。

    Args: tree, batch。
    """
    # pyright: ignore 的理由 —— 树的 predict 在 sklearn 类型面上部分未知；
    # Unknown 立即在 cast 处收敛，不外溢
    return cast(
        "np.ndarray[tuple[int], np.dtype[np.float64]]",
        tree.predict(batch),  # pyright: ignore[reportUnknownMemberType]
    )


def sklearn_version() -> str:
    """当前安装的 sklearn 版本，写进工件供加载时比对。"""
    return _installed_sklearn_version
