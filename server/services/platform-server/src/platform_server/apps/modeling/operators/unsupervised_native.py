"""收敛第三方动态参数与科学计算函数的类型边界。"""

from typing import Any, Protocol, cast

from sklearn import cluster, metrics

from platform_server.apps.modeling.operators.unsupervised_data import Matrix


class _Parameters(Protocol):
    """支持设置参数的估计器协议。"""

    def set_params(self, **parameters: object) -> object:
        """设置估计器参数。Args: parameters。"""
        ...


class _Bandwidth(Protocol):
    """带宽估计函数协议。"""

    def __call__(
        self,
        rows: Matrix,
        *,
        quantile: float,
        n_samples: int,
        random_state: int,
        n_jobs: int,
    ) -> float:
        """估计样本带宽。

        Args: rows, quantile, n_samples, random_state, n_jobs。
        """
        ...


class _Silhouette(Protocol):
    """轮廓系数计算函数协议。"""

    def __call__(
        self, rows: Matrix, labels: list[int], *, metric: str
    ) -> float:
        """计算聚类轮廓系数。Args: rows, labels, metric。"""
        ...


def configured(estimator: object, **parameters: object) -> object:
    """为估计器设置指定参数。Args: estimator, parameters。"""
    return cast(_Parameters, estimator).set_params(**parameters)


def bandwidth(rows: Matrix, quantile: float, size: int, seed: int) -> float:
    """估计聚类所需带宽。Args: rows, quantile, size, seed。"""
    native: Any = cluster
    function = cast(_Bandwidth, native.estimate_bandwidth)
    return function(
        rows, quantile=quantile, n_samples=size, random_state=seed, n_jobs=1
    )


def silhouette(rows: Matrix, labels: list[int], metric: str) -> float:
    """计算聚类结果轮廓系数。Args: rows, labels, metric。"""
    native: Any = metrics
    function = cast(_Silhouette, native.silhouette_score)
    return function(rows, labels, metric=metric)
