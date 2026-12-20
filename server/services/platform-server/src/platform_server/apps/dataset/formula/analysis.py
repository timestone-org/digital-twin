"""定义公式引擎消费的分析模型协议、不可用标识与批量预测备忘状态。"""

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol, runtime_checkable

type PredictArg = float | str | bool | None


@runtime_checkable
class AnalysisModel(Protocol):
    """定义按实参执行单次预测的分析模型协议。"""

    def predict(
        self, args: Sequence[PredictArg], at: datetime | None = None
    ) -> float | None:
        """按位置接收实参并返回预测值，无法计算时为空。Args: args, at。"""
        ...


@dataclass(frozen=True)
class AnalysisUnavailable:
    """表示模型当前不可用及其面向用户的说明。"""

    reason: str


@runtime_checkable
class BatchAnalysisModel(Protocol):
    """定义支持同步批量预测的分析模型协议。"""

    @property
    def should_batch(self) -> bool:
        """判断当前模型是否适合走批量预测。"""
        ...

    def predict_many(
        self, rows: Sequence[tuple[Sequence[PredictArg], datetime | None]]
    ) -> list[float | None]:
        """批量执行预测并按输入顺序返回结果。Args: rows。"""
        ...


@runtime_checkable
class AsyncBatchAnalysisModel(Protocol):
    """定义支持异步单行与批量预测的分析模型协议。"""

    @property
    def should_batch(self) -> bool:
        """判断当前模型是否适合走批量预测。"""
        ...

    async def predict_async(
        self, args: Sequence[PredictArg], at: datetime | None = None
    ) -> float | None:
        """异步预测单行结果。Args: args, at。"""
        ...

    async def predict_many_async(
        self, rows: Sequence[tuple[Sequence[PredictArg], datetime | None]]
    ) -> list[float | None]:
        """异步批量预测多行结果。Args: rows。"""
        ...


# 预测调用输入键（公式标识、实参元组、行时刻）
PredictKey = tuple[str, tuple[PredictArg, ...], datetime | None]


@dataclass
class ModelMemo:
    """记录批量预测的输入结果备忘、错误原因与待处理请求。"""

    values: dict[PredictKey, float | None] = field(
        default_factory=dict[PredictKey, float | None]
    )
    # 预测调用失败原因映射
    errors: dict[PredictKey, str] = field(default_factory=dict[PredictKey, str])
    # 待批量计算的预测请求列表
    requests: list[PredictKey] = field(default_factory=list[PredictKey])
    # 是否处于仅收集请求的阶段
    is_collecting: bool = True
