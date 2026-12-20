"""提供缺失值填充与离群值裁剪两类可拟合预处理算子。"""

import math
from dataclasses import dataclass
from typing import Any, Literal, cast

from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
    column_field,
)
from platform_server.apps.modeling.operators.fitreport import (
    Bound,
    ClipRun,
    ColumnFit,
    FillRun,
    clip_blocks,
    fill_blocks,
)
from platform_server.apps.modeling.operators.fitting import (
    fit_columns,
    training_frame,
)
from platform_server.apps.modeling.operators.frame import (
    CellValue,
    Frame,
    frame_input,
    numbers_of,
    with_column_values,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock

_MIN_BOUND_ROWS = 3  # 计算离群边界所需的最小样本数

type FillStrategy = Literal["mean", "median", "constant"]
# 全空列的处置策略
type AllNullAction = Literal["error", "skip"]


class FillMissingConfig(OperatorConfig):
    """缺失值填充算子配置。"""

    strategy: FillStrategy = Field(
        default="mean",
        title="填充方式",
        description="mean=均值；median=中位数；constant=固定值",
    )
    columns: list[str] = column_field(
        title="处理列",
        description="留空表示除目标列外的全部数值列",
        default_factory=list[str],
    )
    value: float = Field(
        default=0.0,
        title="固定值",
        description="仅在填充方式为固定值时生效",
        json_schema_extra={"x-dt-visible-when": {"strategy": ["constant"]}},
    )
    on_all_null: AllNullAction = Field(
        default="error",
        title="全空列处理方式",
        description=(
            "error=按填充方式处理（均值和中位数不可用时报错）；skip=保留整列空值"
        ),
    )


@register_operator
class FillMissing(OperatorBase):
    """使用训练期拟合的统计量或固定值填充数值列缺失值。"""

    CODE = "fill_missing"  # 算子编码
    NAME = "缺失值填充"  # 算子显示名称
    DESCRIPTION = "使用均值、中位数或固定值填充数值列中的缺失值"  # 算子说明
    CATEGORY = "preprocess"  # 算子分类
    ICON = "droplets"  # 算子图标名
    CONFIG_MODEL = FillMissingConfig  # 算子配置模型
    # 输入端口定义
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口定义
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    REQUIRES_FIT = True  # 需要拟合阶段
    FILLS_MISSING = True  # 声明填充缺失值能力

    def __init__(self, config: OperatorConfig) -> None:
        """初始化缺失值填充算子状态。Args: config。"""
        super().__init__(config)
        self._is_loaded = False
        self._fills: dict[str, float] = {}
        self._fit: dict[str, ColumnFit] = {}
        self._ran: FillRun | None = None

    @property
    def _config(self) -> FillMissingConfig:
        """返回类型收窄后的填充配置。"""
        if not isinstance(self.config, FillMissingConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
            raise OperatorError("填缺失拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """拟合或复用填充值并替换输入帧中的缺失单元格。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        has_fit = self._is_loaded or bool(self._fills)
        keys = (
            tuple(self._fills)
            if has_fit
            else fit_columns(frame, self._config.columns, self.split_plan)
        )
        train = None if has_fit else training_frame(frame, self.split_plan)
        if train is not None:
            self._fits(train, keys)
            self._ran = FillRun(
                source=frame,
                keys=keys,
                fills=dict(self._fills),
                fit=dict(self._fit),
                train_rows=train.row_count,
                strategy=self._config.strategy,
            )
        filled = frame
        for key in self._fills:
            filled = with_column_values(filled, key, self._filled(filled, key))
        return {"frame": filled}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成缺失值填充结果报告块。"""
        return () if self._ran is None else fill_blocks(self._ran)

    @classmethod
    def accepts_empty_fit(cls, config: OperatorConfig) -> bool:
        """判断当前配置是否允许空拟合参数。Args: config。"""
        return (
            isinstance(config, FillMissingConfig)
            and config.on_all_null == "skip"
        )

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出各列的填充值映射。"""
        return dict(self._fills)

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已拟合的列填充值。Args: params。"""
        self.validate_fitted(params)
        self._fills = {key: float(value) for key, value in params.items()}
        self._is_loaded = True

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验各列填充值均为合法数值。Args: params。"""
        for key, value in params.items():
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise OperatorError(f"列「{key}」的填充值不是数")

    def _fits(self, train: Frame, keys: tuple[str, ...]) -> None:
        """在训练数据上计算各目标列的填充值。Args: train, keys。"""
        config = self._config
        for key in keys:
            present = [
                value for value in numbers_of(train, key) if value is not None
            ]
            self._fit[key] = ColumnFit(rows=len(present))
            if not present and config.on_all_null == "skip":
                continue
            self._fills[key] = _fill_value(
                config.strategy, present, config.value, key
            )

    def _filled(self, frame: Frame, key: str) -> list[CellValue]:
        """返回指定列填充缺失后的值列表。Args: frame, key。"""
        fill = self._fills[key]
        return [
            fill if value is None else value for value in numbers_of(frame, key)
        ]


def _fill_value(
    strategy: FillStrategy, present: list[float], constant: float, key: str
) -> float:
    """计算单列在给定策略下的填充值。Args: strategy, present, constant, key。"""
    if strategy == "constant":
        return constant
    if not present:
        raise OperatorError(
            f"列「{key}」整列都是空值，均值 / 中位数都算不出来，"
            "请改用固定值或把这一列去掉"
        )
    if strategy == "mean":
        return sum(present) / len(present)
    ordered = sorted(present)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return (ordered[middle - 1] + ordered[middle]) / 2


type OutlierMethod = Literal["zscore", "iqr"]
# 无法确定边界时的处置策略
type NoBoundAction = Literal["error", "skip"]

_LOW = "low"  # 拟合参数中的下界键名
_HIGH = "high"  # 拟合参数中的上界键名


class ClipOutlierConfig(OperatorConfig):
    """离群裁剪算子配置。"""

    method: OutlierMethod = Field(
        default="zscore",
        title="边界计算方法",
        description=("zscore=标准差法；iqr=四分位距法"),
    )
    threshold: float = Field(
        default=3.0,
        gt=0.0,
        title="边界倍数",
        description="标准差法以均值为中心，四分位距法分别从第一和第三四分位数向外延伸",
    )
    columns: list[str] = column_field(
        title="处理列",
        description="留空表示除目标列外的全部数值列",
        default_factory=list[str],
    )
    on_no_bound: NoBoundAction = Field(
        default="error",
        title="无法确定边界时",
        description="error=报错并停止；skip=保留原值",
    )


@register_operator
class ClipOutlier(OperatorBase):
    """按训练期确定的上下界将数值列离群值裁剪至区间内。"""

    CODE = "clip_outlier"  # 算子编码
    NAME = "离群裁剪"  # 算子显示名称
    DESCRIPTION = "将离群值限制在训练阶段确定的上下界内"  # 算子说明
    CATEGORY = "preprocess"  # 算子分类
    ICON = "gauge"  # 算子图标名
    CONFIG_MODEL = ClipOutlierConfig  # 算子配置模型
    # 输入端口定义
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口定义
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    REQUIRES_FIT = True  # 需要拟合阶段

    def __init__(self, config: OperatorConfig) -> None:
        """初始化离群裁剪算子状态。Args: config。"""
        super().__init__(config)
        self._is_loaded = False
        self._bounds: dict[str, dict[str, float]] = {}
        self._fit: dict[str, ColumnFit] = {}
        self._ran: ClipRun | None = None

    @property
    def _config(self) -> ClipOutlierConfig:
        """返回类型收窄后的裁剪配置。"""
        if not isinstance(self.config, ClipOutlierConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
            raise OperatorError("离群裁剪拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """拟合或复用边界并将输入帧各列裁剪至区间内。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        has_fit = self._is_loaded or bool(self._bounds)
        keys = (
            tuple(self._bounds)
            if has_fit
            else fit_columns(frame, self._config.columns, self.split_plan)
        )
        train = None if has_fit else training_frame(frame, self.split_plan)
        if train is not None:
            self._fits(train, keys)
            self._ran = self._recorded(frame, train, keys)
        clipped = frame
        for key in self._bounds:
            clipped = with_column_values(
                clipped, key, self._clipped(clipped, key)
            )
        return {"frame": clipped}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成离群裁剪结果报告块。"""
        return () if self._ran is None else clip_blocks(self._ran)

    def _recorded(
        self, frame: Frame, train: Frame, keys: tuple[str, ...]
    ) -> ClipRun:
        """构建本次裁剪运行的报告上下文。Args: frame, train, keys。"""
        return ClipRun(
            source=frame,
            train=train,
            keys=keys,
            bounds={
                key: Bound(bound[_LOW], bound[_HIGH])
                for key, bound in self._bounds.items()
            },
            fit=dict(self._fit),
            method=self._config.method,
            threshold=self._config.threshold,
            is_split=self.split_plan is not None,
        )

    @classmethod
    def accepts_empty_fit(cls, config: OperatorConfig) -> bool:
        """判断当前配置是否允许空拟合参数。Args: config。"""
        return (
            isinstance(config, ClipOutlierConfig)
            and config.on_no_bound == "skip"
        )

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出各列的裁剪上下界映射。"""
        return {key: dict(value) for key, value in self._bounds.items()}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已拟合的列裁剪上下界。Args: params。"""
        self.validate_fitted(params)
        self._bounds = {
            key: _bound_entry(key, value) for key, value in params.items()
        }
        self._is_loaded = True

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验各列上下界结构合法且下界不大于上界。Args: params。"""
        for key, value in params.items():
            bound = _bound_entry(key, value)
            if bound[_LOW] > bound[_HIGH]:
                raise OperatorError(f"列「{key}」的下界比上界还大")

    def _fits(self, train: Frame, keys: tuple[str, ...]) -> None:
        """在训练数据上计算各列的裁剪边界。Args: train, keys。"""
        config = self._config
        for key in keys:
            present = [
                value for value in numbers_of(train, key) if value is not None
            ]
            fitted = _bound_of(config.method, present, config.threshold)
            self._fit[key] = ColumnFit(
                rows=len(present),
                stats=None if fitted is None else fitted.stats,
            )
            if fitted is not None:
                self._bounds[key] = fitted.bound
            elif config.on_no_bound != "skip":
                raise OperatorError(
                    f"列「{key}」在训练行上定不出上下界（取值太少或整列都空），"
                    "请把这一列从这一步里去掉"
                )

    def _clipped(self, frame: Frame, key: str) -> list[CellValue]:
        """返回指定列裁剪后的值列表。Args: frame, key。"""
        bound = self._bounds[key]
        return [
            (
                None
                if value is None
                else min(max(value, bound[_LOW]), bound[_HIGH])
            )
            for value in numbers_of(frame, key)
        ]


def _bound_entry(key: str, value: object) -> dict[str, float]:
    """解析单列的裁剪上下界参数。Args: key, value。"""
    if not isinstance(value, dict):
        raise OperatorError(f"列「{key}」的上下界形状不对")
    entry = cast("dict[str, object]", value)
    try:
        return {
            _LOW: float(str(entry[_LOW])),
            _HIGH: float(str(entry[_HIGH])),
        }
    except (KeyError, ValueError) as error:
        raise OperatorError(f"列「{key}」的上下界不是两个数") from error


@dataclass(frozen=True)
class _Fitted:
    """单列拟合所得的裁剪边界与来源统计量。"""

    bound: dict[str, float]
    stats: dict[str, float]


def _bound_of(
    method: OutlierMethod, present: list[float], threshold: float
) -> _Fitted | None:
    """按指定方法计算单列裁剪边界及统计量。Args: method, present, threshold。"""
    if len(present) < _MIN_BOUND_ROWS:
        return None
    if method == "iqr":
        return _iqr_fit(present, threshold)
    return _zscore_fit(present, threshold)


def _zscore_fit(present: list[float], threshold: float) -> _Fitted:
    """按标准差法计算裁剪边界与均值标准差。Args: present, threshold。"""
    mean = sum(present) / len(present)
    variance = sum((value - mean) ** 2 for value in present) / len(present)
    deviation = math.sqrt(variance)
    spread = deviation * threshold
    return _Fitted(
        {_LOW: mean - spread, _HIGH: mean + spread},
        {"mean": mean, "sd": deviation},
    )


def _iqr_fit(present: list[float], threshold: float) -> _Fitted:
    """按四分位距法计算裁剪边界与四分位数。Args: present, threshold。"""
    ordered = sorted(present)
    first = _quantile(ordered, 0.25)
    third = _quantile(ordered, 0.75)
    spread = (third - first) * threshold
    return _Fitted(
        {_LOW: first - spread, _HIGH: third + spread},
        {"q1": first, "q3": third},
    )


def _quantile(ordered: list[float], ratio: float) -> float:
    """计算有序序列指定分位处的插值结果。Args: ordered, ratio。"""
    position = ratio * (len(ordered) - 1)
    low = math.floor(position)
    high = math.ceil(position)
    if low == high:
        return ordered[low]
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)
