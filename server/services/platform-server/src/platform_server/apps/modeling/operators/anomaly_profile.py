"""定义异常检测模型的校准参数契约与相对异常分数计算。"""

from typing import Annotated, Literal, Self

import numpy as np
from pydantic import Field, FiniteFloat, model_validator

from platform_server.apps.modeling.operators.base import OperatorConfig
from platform_server.apps.modeling.operators.unsupervised_config import (
    AnomalyAlgorithm,
)
from platform_server.apps.modeling.operators.unsupervised_data import Matrix

type Positive = Annotated[FiniteFloat, Field(gt=0)]


class AnomalyProfile(OperatorConfig):
    """描述异常检测模型的特征缩放、校准阈值与算法标识。"""

    format_version: Literal["1.0"] = "1.0"
    algorithm: AnomalyAlgorithm
    feature_keys: tuple[str, ...] = Field(min_length=1, max_length=16)
    center: dict[str, FiniteFloat]
    scale: dict[str, Positive]
    threshold_raw: FiniteFloat
    score_scale: Positive
    fit_rows: int = Field(ge=2)
    calibration_rows: int = Field(ge=1)
    constant_columns: tuple[str, ...] = ()

    @model_validator(mode="after")
    def coherent_columns(self) -> Self:
        """校验特征列、缩放参数与常量列记录的一致性。"""
        keys = set(self.feature_keys)
        if len(keys) != len(self.feature_keys) or "" in keys:
            raise ValueError("异常模型特征列必须非空且不重复")
        if set(self.center) != keys or set(self.scale) != keys:
            raise ValueError("异常模型缩放参数与特征列不一致")
        constants = set(self.constant_columns)
        if (
            len(constants) != len(self.constant_columns)
            or not constants <= keys
        ):
            raise ValueError("常量列记录必须来自模型特征且不能重复")
        if constants == keys:
            raise ValueError("正常样本没有变化，无法建立可用异常模型")
        return self

    @property
    def active_positions(self) -> tuple[int, ...]:
        """返回参与模型拟合与评分的有效特征位置。"""
        return tuple(
            seat
            for seat, key in enumerate(self.feature_keys)
            if key not in self.constant_columns
        )


def relative_scores(profile: AnomalyProfile, raw: Matrix) -> list[float]:
    """将原始异常得分转换为相对校准阈值的异常分数。Args: profile, raw。"""
    values = np.exp(
        np.clip((raw - profile.threshold_raw) / profile.score_scale, -30, 30)
    )
    return [float(value) for value in values]
