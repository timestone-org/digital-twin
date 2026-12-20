"""提供建模算子共用的拟合评分、秩检查、特征区间、部分依赖与代表树摘要能力。"""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

from platform_server.apps.modeling.operators.reporting import (
    MAX_PDP,
    MAX_PDP_POINTS,
    MAX_RANGES,
    MAX_TREE_NODES,
    NOTE_HINT,
    Item,
    Pdp,
    ReportBlock,
    annotated,
)
from platform_server.apps.modeling.operators.steps import ratio_of

TREE_DEPTH = 3  # 代表树最大深度
PDP_POINTS = MAX_PDP_POINTS  # 部分依赖曲线网格点数
PDP_ROWS = 200  # 部分依赖背景抽样行数
PDP_CURVES = 6  # 部分依赖曲线默认数量上限
EXP_LIMIT = 700.0  # 几率比指数计算上限
NO_CHILD = -1  # 叶节点子节点占位值
NO_PARENT = -1  # 根节点父节点占位值
BRANCH_LOW = "low"  # 左分支标识
BRANCH_HIGH = "high"  # 右分支标识


@dataclass(frozen=True)
class Scores:
    """预测结果相对真值的拟合评分。"""

    rows: int
    r2: float | None
    rmse: float | None


@dataclass(frozen=True)
class RankCheck:
    """设计矩阵的秩与条件数检查结果。"""

    columns: int
    rank: int
    #: 条件数，无定义时为空
    condition: float | None

    @property
    def is_deficient(self) -> bool:
        """判断设计矩阵是否存在列不满秩。"""
        return self.rank < self.columns


def scores_of(truth: Sequence[float], predicted: Sequence[float]) -> Scores:
    """计算预测值相对真值的 R² 与 RMSE。Args: truth, predicted。"""
    rows = len(truth)
    if rows == 0 or rows != len(predicted):
        return Scores(rows=rows, r2=None, rmse=None)
    mean = sum(truth) / rows
    total = sum((value - mean) ** 2 for value in truth)
    squared = sum(
        (value - guess) ** 2
        for value, guess in zip(truth, predicted, strict=True)
    )
    return Scores(
        rows=rows,
        r2=None if total <= 0 else 1.0 - squared / total,
        rmse=math.sqrt(squared / rows),
    )


def rank_check_of(
    rows: Sequence[Sequence[float]], *, use_intercept: bool
) -> RankCheck | None:
    """计算矩阵秩与条件数，无有效行时返回空。

    Args: rows, use_intercept。
    """
    if not rows or not rows[0]:
        return None
    matrix = np.asarray(rows, dtype=float)
    if use_intercept:
        matrix = np.hstack([matrix, np.ones((matrix.shape[0], 1))])
    spectrum = np.linalg.svd(matrix, compute_uv=False)
    largest = float(spectrum[0])
    smallest = float(spectrum[-1])
    tolerance = largest * max(matrix.shape) * float(np.finfo(float).eps)
    return RankCheck(
        columns=int(matrix.shape[1]),
        rank=int(np.count_nonzero(spectrum > tolerance)),
        condition=None if smallest <= tolerance else largest / smallest,
    )


def sigmas_of(
    rows: Sequence[Sequence[float]], keys: Sequence[str]
) -> dict[str, float]:
    """计算各特征列的标准差。Args: rows, keys。"""
    if not rows or not rows[0]:
        return {}
    spread = np.asarray(rows, dtype=float).std(axis=0)
    return {
        key: float(spread[seat])
        for seat, key in enumerate(keys)
        if seat < spread.size
    }


def ranges_of(
    rows: Sequence[Sequence[float]], keys: Sequence[str]
) -> list[Item]:
    """计算各特征列的取值区间。Args: rows, keys。"""
    if not rows or not rows[0]:
        return []
    matrix = np.asarray(rows, dtype=float)
    low = matrix.min(axis=0)
    high = matrix.max(axis=0)
    return [
        {"key": key, "low": float(low[seat]), "high": float(high[seat])}
        for seat, key in enumerate(keys[:MAX_RANGES])
        if seat < low.size
    ]


def class_items(
    values: Sequence[float], classes: Sequence[float]
) -> list[Item]:
    """统计各类别的样本数与占比。Args: values, classes。"""
    rows = len(values)
    return [
        {
            "name": class_text(one),
            "value": sum(1 for value in values if value == one),
            "ratio": ratio_of(sum(1 for value in values if value == one), rows),
        }
        for one in classes
    ]


def class_text(value: float) -> str:
    """将数值类别格式化为文本标签。Args: value。"""
    return str(int(value)) if float(value).is_integer() else str(value)


def odds_ratio_of(coef: float) -> float | None:
    """计算回归系数对应的几率比。Args: coef。"""
    if not math.isfinite(coef) or abs(coef) > EXP_LIMIT:
        return None
    return math.exp(coef)


def pdp_curves(
    predict: Callable[[list[list[float]]], Sequence[float]],
    rows: Sequence[Sequence[float]],
    keys: Sequence[str],
    *,
    limit: int = PDP_CURVES,
) -> list[Pdp]:
    """计算特征的部分依赖曲线列表。Args: predict, rows, keys, limit。"""
    if not rows or not rows[0]:
        return []
    matrix = np.asarray(rows, dtype=float)
    step = max(1, matrix.shape[0] // PDP_ROWS)
    backdrop = matrix[::step][:PDP_ROWS]
    wanted = keys[: max(0, min(limit, MAX_PDP))]
    return [
        Pdp(
            key=key,
            points=_curve_of(predict, backdrop, matrix[:, seat], seat),
        )
        for seat, key in enumerate(wanted)
        if seat < matrix.shape[1]
    ]


def tree_outline(
    estimator: object, keys: Sequence[str], *, depth: int = TREE_DEPTH
) -> Item | None:
    """生成限深代表树的结构摘要。Args: estimator, keys, depth。"""
    tree = _first_tree(estimator)
    if tree is None:
        return None
    return {"depth": depth, "nodes": _walked(tree, keys, depth)}


def with_hints(block: ReportBlock, notes: Sequence[str]) -> ReportBlock:
    """为报告块附加提示说明。Args: block, notes。"""
    return annotated(block, NOTE_HINT, notes)


def _curve_of(
    predict: Callable[[list[list[float]]], Sequence[float]],
    backdrop: Any,
    column: Any,
    seat: int,
) -> list[list[float]]:
    """计算单个特征的部分依赖曲线点列。

    Args: predict, backdrop, column, seat。
    """
    low = float(column.min())
    high = float(column.max())
    grid = (
        np.linspace(low, high, PDP_POINTS)
        if high > low
        else np.asarray([low], dtype=float)
    )
    points: list[list[float]] = []
    for value in grid:
        probe = backdrop.copy()
        probe[:, seat] = value
        guessed = predict([[float(cell) for cell in row] for row in probe])
        points.append([float(value), sum(guessed) / len(guessed)])
    return points


def _first_tree(estimator: object) -> Any | None:
    """获取估计器中的首棵树结构。Args: estimator。"""
    own: Any | None = getattr(estimator, "tree_", None)
    if own is not None:
        return own
    members: Any | None = getattr(estimator, "estimators_", None)
    if members is None or len(members) == 0:
        return None
    first: Any = members[0]
    inner: Any | None = getattr(first, "tree_", None)
    if inner is not None:
        return inner
    return None if len(first) == 0 else getattr(first[0], "tree_", None)


def _walked(tree: Any, keys: Sequence[str], depth: int) -> list[Item]:
    """按限定深度收集树节点明细。Args: tree, keys, depth。"""
    shape = _TreeShape(tree, keys)
    made: list[Item] = []
    queue: list[tuple[int, int, str, int]] = [(0, NO_PARENT, "", 0)]
    while queue and len(made) < MAX_TREE_NODES:
        seat, parent, branch, level = queue.pop(0)
        is_leaf = shape.left[seat] == NO_CHILD or level >= depth
        made.append(shape.node_at(seat, parent, branch, is_leaf=is_leaf))
        if is_leaf:
            continue
        queue.append((shape.left[seat], seat, BRANCH_LOW, level + 1))
        queue.append((shape.right[seat], seat, BRANCH_HIGH, level + 1))
    return made


class _TreeShape:
    """封装单棵树节点的读取视图。"""

    def __init__(self, tree: Any, keys: Sequence[str]) -> None:
        """初始化树节点结构视图。Args: tree, keys。"""
        self._keys = keys
        self.left: list[int] = [int(item) for item in tree.children_left]
        self.right: list[int] = [int(item) for item in tree.children_right]
        self._features: list[int] = [int(item) for item in tree.feature]
        self._thresholds: list[float] = [float(item) for item in tree.threshold]
        self._samples: list[int] = [int(item) for item in tree.n_node_samples]
        self._values: list[float] = [
            float(np.asarray(item, dtype=float).reshape(-1)[0])
            for item in tree.value
        ]

    def node_at(
        self, seat: int, parent: int, branch: str, *, is_leaf: bool
    ) -> Item:
        """将指定节点转换为报告明细项。Args: seat, parent, branch, is_leaf。"""
        feature = self._features[seat]
        named = 0 <= feature < len(self._keys) and not is_leaf
        return {
            "id": seat,
            "parent": parent,
            "branch": branch,
            "key": self._keys[feature] if named else "",
            "threshold": None if not named else self._thresholds[seat],
            "value": self._values[seat],
            "samples": self._samples[seat],
            "is_leaf": is_leaf,
        }
