"""提供预测结果限幅、条件替换、取整与达标归零等后处理算子。"""

import math
from collections.abc import Callable, Sequence
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Context, Decimal
from operator import eq, ge, gt, le, lt, ne
from typing import Any, Literal, Self

from pydantic import Field, model_validator

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.frame import (
    frame_input,
    numbers_of,
    with_column_values,
)
from platform_server.apps.modeling.operators.model import SCORED_PRED
from platform_server.apps.modeling.operators.modelstats import with_hints
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    CellChange,
    ReportBlock,
    bins_block,
    cells_block,
)
from platform_server.apps.modeling.operators.steps import (
    column_bins,
    spread_of,
)

PORT = "scored"  # 输入输出打分端口名
MAX_DECIMALS = 6  # 取整保留小数位上限
_DECIMAL_PRECISION = 340  # 十进制量化计算精度
# 未触发调整时的提示说明
UNTOUCHED_NOTE = "这批测试行一个数都没有被改：规则在这批数据上没有触发"

type CompareOp = Literal["lt", "lte", "gt", "gte", "eq", "ne"]
type RoundMode = Literal["nearest", "floor", "ceil"]

_COMPARE: dict[str, Callable[[float, float], bool]] = {  # 比较运算映射表
    "lt": lt,
    "lte": le,
    "gt": gt,
    "gte": ge,
    "eq": eq,
    "ne": ne,
}
_ROUNDING: dict[str, str] = {  # 取整模式映射表
    "nearest": ROUND_HALF_UP,
    "floor": ROUND_FLOOR,
    "ceil": ROUND_CEILING,
}


class PredictionPostprocess(OperatorBase):
    """预测值后处理算子的基类。"""

    CATEGORY = "postprocess"  # 算子分类
    ICON = "ruler"  # 算子图标名
    INPUTS = (  # 输入端口定义
        PortSpec(
            name=PORT,
            contract=CONTRACT_FRAME,
            label="模型打分",
            description="回归模型或上一个后处理的打分输出",
        ),
    )
    OUTPUTS = (  # 输出端口定义
        PortSpec(name=PORT, contract=CONTRACT_FRAME, label="处理后打分"),
    )

    def __init__(self, config: OperatorConfig) -> None:
        """初始化后处理算子及前后值记录。Args: config。"""
        super().__init__(config)
        self.before: list[float | None] = []
        self.after: list[float | None] = []

    def adjust(self, value: float) -> float:
        """调整单个有限预测值。Args: value。"""
        raise NotImplementedError

    def adjust_rows(self, values: Sequence[float | None]) -> list[float | None]:
        """逐行调整预测值并保留空值与非有限值。Args: values。"""
        return [
            (
                value
                if value is None or not math.isfinite(value)
                else self.adjust(value)
            )
            for value in values
        ]

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """改写打分帧的预测列并保留其余列与行序。Args: inputs。"""
        frame = frame_input(inputs, PORT)
        self.before = numbers_of(frame, SCORED_PRED)
        self.after = self.adjust_rows(self.before)
        return {PORT: with_column_values(frame, SCORED_PRED, [*self.after])}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成预测值调整统计与分布报告块。"""
        if not self.before:
            return ()
        return (self._changed_block(), *self._bins_blocks())

    def _changed_block(self) -> ReportBlock:
        """生成被修改单元格的统计报告块。"""
        changed = [
            before
            for before, after in zip(self.before, self.after, strict=True)
            if before is not None and math.isfinite(before) and before != after
        ]
        made = cells_block(
            BlockAt(
                zone="step",
                title="预测值调整统计",
                port=PORT,
                tier=TIER_SCALAR,
            ),
            [
                CellChange(
                    key=SCORED_PRED,
                    changed=len(changed),
                    low=min(changed, default=None),
                    high=max(changed, default=None),
                    samples=tuple(changed),
                )
            ],
        )
        return made if changed else with_hints(made, (UNTOUCHED_NOTE,))

    def _bins_blocks(self) -> tuple[ReportBlock, ...]:
        """生成调整前后预测值的对比分布报告块。"""
        numbers = [
            value
            for value in (*self.before, *self.after)
            if value is not None and math.isfinite(value)
        ]
        if not numbers:
            return ()
        low, high = min(numbers), max(numbers)
        return (
            bins_block(
                BlockAt(
                    zone="charts",
                    title="调整前后预测值分布",
                    port=PORT,
                    tier=TIER_SMALL,
                    is_primary=True,
                ),
                (
                    column_bins(
                        "改前", spread_of(self.before, low=low, high=high)
                    ),
                    column_bins(
                        "改后", spread_of(self.after, low=low, high=high)
                    ),
                ),
            ),
        )


class ClampPredictionConfig(OperatorConfig):
    """预测限幅算子配置。"""

    lower: float | None = Field(
        default=0.0,
        title="下限",
        description="低于下限时取下限值，留空表示不设下限",
    )
    upper: float | None = Field(
        default=None,
        title="上限",
        description="高于上限时取上限值，留空表示不设上限",
    )

    @model_validator(mode="after")
    def check_bounds(self) -> Self:
        """校验上下限至少设置一项且下限不大于上限。"""
        if self.lower is None and self.upper is None:
            raise ValueError("下限与上限至少填一个")
        if (
            self.lower is not None
            and self.upper is not None
            and self.lower > self.upper
        ):
            raise ValueError("下限不能大于上限")
        return self


@register_operator
class ClampPrediction(PredictionPostprocess):
    """将预测值限制在指定上下界区间内。"""

    CODE = "clamp_prediction"  # 算子编码
    NAME = "预测限幅"  # 算子显示名称
    DESCRIPTION = "预测值超出上下限时取边界值，例如小于 0 时等于 0"  # 算子说明
    CONFIG_MODEL = ClampPredictionConfig  # 算子配置模型

    def adjust(self, value: float) -> float:
        """将单个预测值限制在区间内。Args: value。"""
        config = self.config
        if not isinstance(config, ClampPredictionConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
            raise OperatorError("预测限幅拿到了不匹配的参数")
        if config.lower is not None and value < config.lower:
            return config.lower
        if config.upper is not None and value > config.upper:
            return config.upper
        return value


class ReplacePredictionConfig(OperatorConfig):
    """预测条件替换算子配置。"""

    op: CompareOp = Field(
        default="lt",
        title="比较运算符",
        description=(
            "lt=小于；lte=小于等于；gt=大于；gte=大于等于；eq=等于；ne=不等于"
        ),
    )
    threshold: float = Field(default=0.0, title="比较值")
    value: float = Field(
        default=0.0, title="替换值", description="条件成立时使用该值替换预测值"
    )


@register_operator
class ReplacePrediction(PredictionPostprocess):
    """在满足比较条件时将预测值替换为指定数值。"""

    CODE = "replace_prediction"  # 算子编码
    NAME = "预测条件替换"  # 算子显示名称
    # 算子说明
    DESCRIPTION = "预测值满足条件时换成给定的数，例如小于 5 时等于 0"
    CONFIG_MODEL = ReplacePredictionConfig  # 算子配置模型

    def adjust(self, value: float) -> float:
        """在预测值满足条件时返回替换值。Args: value。"""
        config = self.config
        if not isinstance(config, ReplacePredictionConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
            raise OperatorError("预测条件替换拿到了不匹配的参数")
        if _COMPARE[config.op](value, config.threshold):
            return config.value
        return value


class RoundPredictionConfig(OperatorConfig):
    """预测取整算子配置。"""

    decimals: int = Field(
        default=0,
        ge=0,
        le=MAX_DECIMALS,
        title="保留小数位数",
        description="0 表示取整数",
    )
    mode: RoundMode = Field(
        default="nearest",
        title="取整方式",
        description="nearest=四舍五入；floor=向下取整；ceil=向上取整",
    )


@register_operator
class RoundPrediction(PredictionPostprocess):
    """按指定小数位和舍入模式对预测值取整。"""

    CODE = "round_prediction"  # 算子编码
    NAME = "预测取整"  # 算子显示名称
    DESCRIPTION = "按指定小数位数和取整方式处理预测值"  # 算子说明
    CONFIG_MODEL = RoundPredictionConfig  # 算子配置模型

    def adjust(self, value: float) -> float:
        """按配置小数位对预测值取整。Args: value。"""
        config = self.config
        if not isinstance(config, RoundPredictionConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
            raise OperatorError("预测取整拿到了不匹配的参数")
        return float(
            Decimal(str(value)).quantize(
                Decimal(1).scaleb(-config.decimals),
                rounding=_ROUNDING[config.mode],
                context=Context(prec=_DECIMAL_PRECISION),
            )
        )


COMPLIANCE_FACT = "instant_compliance"  # 开机前即时达标标识列名


def apply_compliance(
    values: Sequence[float | None], facts: Sequence[object]
) -> list[float | None]:
    """按事件实测达标状态归零并保留缺测或未达标预测。Args: values, facts。"""
    return [
        (
            0.0
            if fact == 1 and value is not None and math.isfinite(value)
            else value
        )
        for value, fact in zip(values, facts, strict=True)
    ]


@register_operator
class HvacComplianceZero(PredictionPostprocess):
    """按同一事件的开机前实测状态归零。"""

    CODE = "hvac_compliance_zero"  # 算子编码
    NAME = "开机前已达标归零"  # 算子显示名称
    # 算子说明
    DESCRIPTION = "房间各机组的实测值均满足当时生效的范围时，输出零分钟"
    CONFIG_MODEL = OperatorConfig  # 算子配置模型
    INPUTS = (  # 输入端口定义
        *PredictionPostprocess.INPUTS,
        PortSpec(name="facts", contract=CONTRACT_FRAME, label="原始开机事件"),
    )

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """按开机前达标状态更新打分预测列。Args: inputs。"""
        scored = frame_input(inputs, PORT)
        facts = frame_input(inputs, "facts")
        if scored.index is None or facts.index is None:
            raise OperatorError("开机事件与模型打分均需保留时间索引")
        by_time = dict(
            zip(facts.index, facts.values_of(COMPLIANCE_FACT), strict=True)
        )
        if len(by_time) != len(facts.index) or not by_time.keys() >= set(
            scored.index
        ):
            raise OperatorError("打分与开机事件时间无法唯一对应")
        self.before = numbers_of(scored, SCORED_PRED)
        self.after = apply_compliance(
            self.before, [by_time[t] for t in scored.index]
        )
        return {PORT: with_column_values(scored, SCORED_PRED, [*self.after])}
