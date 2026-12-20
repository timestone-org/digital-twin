"""无监督样本切分与正常工况异常检测算子。"""

from itertools import pairwise
from typing import Any, Literal

from pydantic import Field, ValidationError

from platform_server.apps.modeling.operators.anomaly_stats import (
    DistanceProfile,
    FitOptions,
    fit_profile,
    score_frame,
)
from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    CONTRACT_METRICS,
    CONTRACT_MODEL,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.frame import (
    Frame,
    FrameColumn,
    frame_input,
    select_rows,
    split_row_indices,
)
from platform_server.apps.modeling.operators.payloads import (
    MetricsPayload,
    ModelPayload,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    TIER_SMALL,
    BlockAt,
    ReportBlock,
    RowCounts,
    Scale,
    breakdown_block,
    rows_block,
)

TASK_ANOMALY = "anomaly_detection"  # 异常检测任务标识
ANOMALY_THRESHOLD = 1.0  # 相对异常判定阈值
SCORE_KEY = "anomaly_score"  # 异常分数输出列名
FLAG_KEY = "is_anomaly"  # 异常判定输出列名


class SplitSamplesConfig(OperatorConfig):
    """无目标列的时序切分参数。"""

    method: Literal["time_order"] = Field(
        default="time_order",
        title="切分方式",
        description="time_order=按时间先后留出测试段",
        json_schema_extra={"enum": ["time_order"]},
    )
    test_ratio: float = Field(default=0.2, gt=0, lt=0.5, title="测试段比例")
    random_state: int = Field(
        default=42,
        ge=0,
        le=2**32 - 1,
        title="保留的随机种子",
        description="仅用于统一切分计划，时序切分不使用随机数",
    )
    min_test_rows: int = Field(
        default=20, ge=1, le=10000, title="测试段最少行数"
    )


@register_operator
class SplitSamples(OperatorBase):
    """无监督数据按时间顺序切分，不伪造目标列。"""

    CODE = "split_samples"  # 算子唯一编码
    NAME = "无监督样本切分"  # 算子显示名称
    DESCRIPTION = "按时间顺序切出训练与测试段，不需要目标列"  # 算子功能简介
    CATEGORY = "model"  # 算子所属分类
    ICON = "layers"  # 算子面板图标名
    CONFIG_MODEL = SplitSamplesConfig  # 算子参数模型
    # 输入端口
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="样本"),)
    OUTPUTS = (  # 输出端口
        PortSpec(name="train", contract=CONTRACT_FRAME, label="训练"),
        PortSpec(name="test", contract=CONTRACT_FRAME, label="测试"),
    )
    ENABLED_IN_SERVING = False  # 推理阶段不启用
    CHANGES_ROW_COUNT = True  # 会改变输出行数
    PROVIDES_SPLIT_PLAN = True  # 提供样本切分计划

    def __init__(self, config: OperatorConfig) -> None:
        """初始化无监督样本切分算子。Args: config。"""
        super().__init__(config)
        self._split = SplitSamplesConfig.model_validate(config.model_dump())
        self._counts: tuple[int, int] | None = None

    def run(self, inputs: dict[str, object]) -> dict[str, Frame]:
        """按时间顺序将输入样本切分为训练段与测试段。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        _check_order(frame)
        config = self._split
        train, test = split_row_indices(
            frame.row_count,
            method=config.method,
            test_ratio=config.test_ratio,
            random_state=config.random_state,
        )
        if len(test) < config.min_test_rows:
            raise OperatorError(
                f"测试段不足 {config.min_test_rows} 行，请增加正常工况样本"
            )
        self._counts = (len(train), len(test))
        return {
            "train": select_rows(frame, train),
            "test": select_rows(frame, test),
        }

    def report(self) -> tuple[ReportBlock, ...]:
        """生成样本切分统计报告块。"""
        if self._counts is None:
            return ()
        train, test = self._counts
        return (
            rows_block(
                BlockAt(zone="step", title="无监督时序切分"),
                RowCounts(
                    before=train + test,
                    after=train + test,
                    ratio_actual=test / (train + test),
                ),
            ),
        )


class AnomalyDistanceConfig(OperatorConfig):
    """正常工况距离模型参数。"""

    quantile: float = Field(
        default=0.99,
        ge=0.95,
        le=0.9999,
        title="校准分位数",
        description="越高越宽松；它不是故障概率或准确率",
    )
    shrinkage: float = Field(
        default=0.05,
        ge=0.001,
        le=1.0,
        title="协方差收缩",
        description="避免强相关或常量传感器导致矩阵奇异",
    )
    scale_floor: float = Field(
        default=0.01,
        ge=1e-9,
        le=1e6,
        title="最小数值尺度",
        description="各列标准差的下限，常量列也可检测偏离；按传感器单位设置",
    )


@register_operator
class AnomalyDistance(OperatorBase):
    """基于正常工况样本拟合异常检测模型并输出异常分数与判定。"""

    CODE = "anomaly_distance"  # 算子唯一编码
    MODEL_TASK = TASK_ANOMALY  # 对应模型任务类型
    NAME = "设备工况异常检测"  # 算子显示名称
    # 算子功能简介
    DESCRIPTION = "用正常样本学习多变量关系，分数大于 1 判异常；无需故障标签"
    CATEGORY = "model"  # 算子所属分类
    ICON = "activity"  # 算子面板图标名
    CONFIG_MODEL = AnomalyDistanceConfig  # 算子参数模型
    INPUTS = (  # 输入端口
        PortSpec(name="train", contract=CONTRACT_FRAME, label="正常训练样本"),
        PortSpec(name="test", contract=CONTRACT_FRAME, label="测试样本"),
    )
    OUTPUTS = (  # 输出端口
        PortSpec(name="model", contract=CONTRACT_MODEL, label="模型"),
        PortSpec(name="scored", contract=CONTRACT_FRAME, label="异常判定"),
        PortSpec(name="metrics", contract=CONTRACT_METRICS, label="测试概况"),
    )
    REQUIRES_FIT = True  # 需要训练拟合
    SERVING_CHANNEL = "json"  # 推理发布通道

    def __init__(self, config: OperatorConfig) -> None:
        """初始化设备工况异常检测算子。Args: config。"""
        super().__init__(config)
        self._anomaly = AnomalyDistanceConfig.model_validate(
            config.model_dump()
        )
        self._profile: DistanceProfile | None = None
        self._scores: list[float] | None = None

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明异常判定输出端口的固定列名。Args: config, inputs。"""
        del config, inputs
        return {"scored": (SCORE_KEY, FLAG_KEY)}

    def run(self, inputs: dict[str, object]) -> dict[str, object]:
        """拟合正常工况模型并对测试样本生成异常判定与指标。Args: inputs。"""
        train, test = frame_input(inputs, "train"), frame_input(inputs, "test")
        _check_pair(train, test)
        config = self._anomaly
        self._profile = fit_profile(
            train,
            FitOptions(config.quantile, config.shrinkage, config.scale_floor),
        )
        scores = self.predict_rows(test)
        self._scores = scores
        return {
            "model": ModelPayload(
                algo=self.CODE,
                task=TASK_ANOMALY,
                feature_keys=train.keys,
                target_key=None,
                hyper_params=config.model_dump(),
                fitted=self.dump_fitted(),
            ),
            "scored": Frame(
                columns=(
                    FrameColumn(key=SCORE_KEY, name="异常分数", dtype="number"),
                    FrameColumn(key=FLAG_KEY, name="是否异常", dtype="bool"),
                ),
                rows=tuple(
                    (score, score > ANOMALY_THRESHOLD) for score in scores
                ),
                index=test.index,
                provenance=test.provenance,
            ),
            "metrics": MetricsPayload(
                task=TASK_ANOMALY,
                metrics={
                    "test_rows": float(len(scores)),
                    "anomaly_rate": sum(
                        score > ANOMALY_THRESHOLD for score in scores
                    )
                    / len(scores),
                    "threshold": ANOMALY_THRESHOLD,
                },
            ),
        }

    def predict_rows(self, frame: Frame) -> list[float]:
        """计算输入样本帧各行的异常分数。Args: frame。"""
        if self._profile is None:
            raise OperatorError("异常检测模型尚未训练")
        return score_frame(self._profile, frame)

    def dump_fitted(self) -> dict[str, Any]:
        """导出已拟合的异常检测参数。"""
        return (
            {}
            if self._profile is None
            else self._profile.model_dump(mode="json")
        )

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已拟合的异常检测参数。Args: params。"""
        self._profile = _load_profile(params)

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验异常检测拟合参数是否合法。Args: params。"""
        _load_profile(params)

    def report(self) -> tuple[ReportBlock, ...]:
        """生成独立测试段异常判定分布报告块。"""
        scores = self._scores
        if scores is None:
            return ()
        anomalous = sum(score > ANOMALY_THRESHOLD for score in scores)
        items = [
            {"name": "未判异常", "value": len(scores) - anomalous},
            {"name": "判为异常", "value": anomalous},
        ]
        scale = Scale(
            label="分数大于 1 判异常；未提供故障标签，不能据此计算准确率",
            unit="行",
        )
        return (
            breakdown_block(
                BlockAt(zone="step", title="独立测试段异常判定"),
                scale,
                items,
            ),
            breakdown_block(
                BlockAt(
                    zone="charts",
                    title="测试段判定分布",
                    tier=TIER_SMALL,
                    is_primary=True,
                ),
                scale,
                items,
            ),
        )


def _load_profile(params: dict[str, Any]) -> DistanceProfile:
    """解析并校验异常检测拟合参数。Args: params。"""
    try:
        return DistanceProfile.model_validate(params)
    except ValidationError as error:
        raise OperatorError(
            "异常检测拟合参数不完整或无效，请重新训练"
        ) from error


def _check_order(frame: Frame) -> None:
    """校验样本帧具备严格递增的时间索引。Args: frame。"""
    if frame.index is None or len(frame.index) != frame.row_count:
        raise OperatorError("无监督时序切分需要每行的时间索引")
    if any(right <= left for left, right in pairwise(frame.index)):
        raise OperatorError("样本时刻必须唯一且严格递增")


def _check_pair(train: Frame, test: Frame) -> None:
    """校验训练与测试样本帧的时序顺序与列契约。Args: train, test。"""
    _check_order(train)
    _check_order(test)
    if not train.rows or not test.rows:
        raise OperatorError("训练和测试样本都不能为空")
    if train.keys != test.keys or any(
        column.role != "feature" for column in train.columns
    ):
        raise OperatorError("异常检测只接收相同列序的特征帧，不需要目标列")
    if (
        train.index is not None
        and test.index is not None
        and train.index[-1] >= test.index[0]
    ):
        raise OperatorError("测试样本必须晚于训练样本，不能重叠")
