"""提供基于历史窗口的滞后特征与滚动统计特征算子。"""

import math
from dataclasses import replace
from typing import Annotated, Any, Literal

from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
    column_field,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    CellValue,
    Frame,
    FrameColumn,
    frame_input,
    numbers_of,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.operators.windowblocks import (
    LagRun,
    RollingRun,
    is_out_of_order,
    lag_blocks,
    rolling_blocks,
    valid_counts,
)

FEATURE_JOINER = "@"  # 派生特征列名分隔符
MAX_LAG = 100  # 滞后期数上限
MAX_WINDOW = 500  # 滚动窗口宽度上限

type RollingStat = Literal["mean", "sum", "min", "max", "std"]
ROLLING_STATS: tuple[str, ...] = ("max", "mean", "min", "std", "sum")  # 统计项
DEFAULT_LAGS = (1,)  # 默认滞后期数
DEFAULT_ROLLING_STATS: tuple[RollingStat, ...] = ("mean",)  # 默认统计项


class LagFeatureConfig(OperatorConfig):
    """滞后特征的配置参数。"""

    columns: list[str] = column_field(
        title="输入列",
        description="留空时不生成新特征",
        default_factory=list[str],
    )
    lags: list[Annotated[int, Field(ge=1, le=MAX_LAG)]] = Field(
        default_factory=lambda: list(DEFAULT_LAGS),
        min_length=1,
        title="滞后期数",
        description="每个滞后期生成一列，1 表示上一行的值",
        json_schema_extra={"default": list(DEFAULT_LAGS)},
    )


@register_operator
class LagFeature(OperatorBase):
    """生成指定行偏移量的历史滞后特征列。"""

    CODE = "lag_feature"  # 算子标识
    NAME = "滞后特征"  # 算子名称
    DESCRIPTION = "根据指定的行数偏移量生成历史特征"  # 算子说明
    CATEGORY = "feature"  # 算子分类
    ICON = "trending-up"  # 算子图标
    CONFIG_MODEL = LagFeatureConfig  # 配置模型
    # 输入端口
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    SERVING_NEEDS_WINDOW = True  # 推理期需要历史窗口

    def __init__(self, config: OperatorConfig) -> None:
        """初始化滞后特征算子。Args: config。"""
        super().__init__(config)
        self._ran: LagRun | None = None

    @property
    def _config(self) -> LagFeatureConfig:
        """返回校验后的滞后特征配置。"""
        if not isinstance(self.config, LagFeatureConfig):  # pragma: no cover  # 注册表保证参数类型  # noqa: E501  # fmt: skip
            raise OperatorError("滞后特征拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """推导追加滞后特征列后的输出列集。Args: config, inputs。"""
        given = inputs.get("frame")
        if given is None or not isinstance(config, LagFeatureConfig):
            return {"frame": None}
        return {"frame": (*given, *_lag_keys(config))}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """按行序生成并追加滞后特征列。Args: inputs。"""
        config = self._config
        frame = frame_input(inputs, "frame")
        columns = _deduped(list(config.columns))
        _refuse_clashes(frame, _lag_keys(config))
        lags = _checked(config.lags, MAX_LAG, "滞后期数")
        made = [
            (
                f"{key}{FEATURE_JOINER}lag{lag}",
                _shifted(numbers_of(frame, key), lag),
                frame.column_of(key).unit,
            )
            for key in columns
            for lag in lags
        ]
        result = _appended(frame, made)
        self._ran = self._recorded(frame, result, columns, lags)
        return {"frame": result}

    def report(self) -> tuple[ReportBlock, ...]:
        """返回滞后特征步骤的结果报告块。"""
        return () if self._ran is None else lag_blocks(self._ran)

    def _recorded(
        self, frame: Frame, result: Frame, columns: list[str], lags: list[int]
    ) -> LagRun:
        """记录本步骤的执行摘要。Args: frame, result, columns, lags。"""
        config = self._config
        return LagRun(
            made=tuple(
                (f"{key}{FEATURE_JOINER}lag{lag}", lag)
                for key in columns
                for lag in lags
            ),
            sources=tuple(columns),
            lags=tuple(lags),
            configured=len(config.lags),
            kept=len(result.columns),
            rows=frame.row_count,
            is_out_of_order=is_out_of_order(frame.index),
        )


class RollingFeatureConfig(OperatorConfig):
    """滚动统计的配置参数。"""

    columns: list[str] = column_field(
        title="输入列",
        description="留空时不生成新特征",
        default_factory=list[str],
    )
    window: int = Field(
        default=3,
        ge=2,
        le=MAX_WINDOW,
        title="窗口宽度（行）",
        description="按行数设置窗口，包含当前行",
    )
    stats: list[RollingStat] = Field(
        default_factory=lambda: list(DEFAULT_ROLLING_STATS),
        min_length=1,
        title="统计指标",
        description=(
            "mean=均值；sum=求和；min=最小；max=最大；std=标准差（总体口径）"
        ),
        json_schema_extra={"default": list(DEFAULT_ROLLING_STATS)},
    )


@register_operator
class RollingFeature(OperatorBase):
    """按滚动窗口生成均值、总和、极值或标准差特征列。"""

    CODE = "rolling_feature"  # 算子标识
    NAME = "滚动统计"  # 算子名称
    DESCRIPTION = "按滚动窗口计算均值、总和、极值或标准差"  # 算子说明
    CATEGORY = "feature"  # 算子分类
    ICON = "activity"  # 算子图标
    CONFIG_MODEL = RollingFeatureConfig  # 配置模型
    # 输入端口
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    SERVING_NEEDS_WINDOW = True  # 推理期需要历史窗口

    def __init__(self, config: OperatorConfig) -> None:
        """初始化滚动统计算子。Args: config。"""
        super().__init__(config)
        self._ran: RollingRun | None = None

    @property
    def _config(self) -> RollingFeatureConfig:
        """返回校验后的滚动统计配置。"""
        if not isinstance(
            self.config, RollingFeatureConfig
        ):  # pragma: no cover  # 注册表保证参数类型
            raise OperatorError("滚动统计拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """推导追加滚动统计列后的输出列集。Args: config, inputs。"""
        given = inputs.get("frame")
        if given is None or not isinstance(config, RollingFeatureConfig):
            return {"frame": None}
        return {"frame": (*given, *_rolling_keys(config))}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """按滚动窗口计算并追加统计特征列。Args: inputs。"""
        config = self._config
        frame = frame_input(inputs, "frame")
        columns = _deduped(list(config.columns))
        _refuse_clashes(frame, _rolling_keys(config))
        stats = _deduped(list(config.stats))
        made = [
            (
                f"{key}{FEATURE_JOINER}{stat}{config.window}",
                _rolled(numbers_of(frame, key), config.window, stat),
                frame.column_of(key).unit,
            )
            for key in columns
            for stat in stats
        ]
        result = _appended(frame, made)
        self._ran = self._recorded(frame, result, columns, stats)
        return {"frame": result}

    def report(self) -> tuple[ReportBlock, ...]:
        """返回滚动统计步骤的结果报告块。"""
        return () if self._ran is None else rolling_blocks(self._ran)

    def _recorded(
        self,
        frame: Frame,
        result: Frame,
        columns: list[str],
        stats: list[str],
    ) -> RollingRun:
        """记录本步骤的执行摘要。Args: frame, result, columns, stats。"""
        config = self._config
        return RollingRun(
            made=tuple(
                (f"{key}{FEATURE_JOINER}{stat}{config.window}", key)
                for key in columns
                for stat in stats
            ),
            sources=tuple(columns),
            stats=tuple(stats),
            window=config.window,
            kept=len(result.columns),
            rows=frame.row_count,
            counts={
                key: valid_counts(numbers_of(frame, key), config.window)
                for key in columns
            },
            is_out_of_order=is_out_of_order(frame.index),
        )


def _lag_keys(config: LagFeatureConfig) -> tuple[str, ...]:
    """生成滞后特征的输出列键。Args: config。"""
    return tuple(
        f"{key}{FEATURE_JOINER}lag{lag}"
        for key in _deduped(list(config.columns))
        for lag in _checked(config.lags, MAX_LAG, "滞后期数")
    )


def _rolling_keys(config: RollingFeatureConfig) -> tuple[str, ...]:
    """生成滚动统计的输出列键。Args: config。"""
    return tuple(
        f"{key}{FEATURE_JOINER}{stat}{config.window}"
        for key in _deduped(list(config.columns))
        for stat in _deduped(list(config.stats))
    )


def _checked(values: list[int], limit: int, label: str) -> list[int]:
    """校验档位范围并去重排序。Args: values, limit, label。"""
    for value in values:
        if value < 1 or value > limit:
            raise OperatorError(
                f"{label}要在 1 到 {limit} 之间，给的是 {value}"
            )
    return sorted(set(values))


def _deduped(values: list[str]) -> list[str]:
    """按原始顺序去除重复项。Args: values。"""
    seen: list[str] = []
    for value in values:
        if value not in seen:
            seen.append(value)
    return seen


def _refuse_clashes(frame: Frame, made: tuple[str, ...]) -> None:
    """校验待生成列名不含重复且不与已有列冲突。Args: frame, made。"""
    if len(set(made)) != len(made):
        raise OperatorError("要造的列名有重复")
    taken = set(frame.keys) & set(made)
    if taken:
        raise OperatorError(f"要造的列名已经有了：{'、'.join(sorted(taken))}")


def _shifted(values: list[float | None], lag: int) -> list[CellValue]:
    """将序列向后平移指定行数并在头部补空值。Args: values, lag。"""
    kept: list[CellValue] = list(values[: len(values) - lag])
    blanks: list[CellValue] = [None] * lag
    return blanks + kept


def _rolled(
    values: list[float | None], window: int, stat: str
) -> list[CellValue]:
    """按滚动窗口计算单列统计值。Args: values, window, stat。"""
    found: list[CellValue] = []
    for position in range(len(values)):
        if position + 1 < window:
            found.append(None)
            continue
        chunk = [
            value
            for value in values[position + 1 - window : position + 1]
            if value is not None
        ]
        found.append(None if not chunk else _folded(chunk, stat))
    return found


def _folded(chunk: list[float], stat: str) -> float:
    """对窗口内有效数值计算指定统计量。Args: chunk, stat。"""
    if stat == "sum":
        return sum(chunk)
    if stat == "min":
        return min(chunk)
    if stat == "max":
        return max(chunk)
    mean = sum(chunk) / len(chunk)
    if stat == "mean":
        return mean
    return math.sqrt(sum((value - mean) ** 2 for value in chunk) / len(chunk))


def _appended(
    frame: Frame, made: list[tuple[str, list[CellValue], str]]
) -> Frame:
    """将新生成的特征列追加到数据帧。Args: frame, made。"""
    columns = (
        *frame.columns,
        *(
            FrameColumn(
                key=key,
                name=key,
                dtype=DTYPE_NUMBER,
                unit=unit,
            )
            for key, _, unit in made
        ),
    )
    rows = tuple(
        (*row, *(values[position] for _, values, _ in made))
        for position, row in enumerate(frame.rows)
    )
    return replace(frame, columns=columns, rows=rows)
