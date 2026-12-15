"""不带拟合的行列清洗算子：类型归一、丢缺失、条件过滤。

分类都是 `preprocess`，与 `preprocess.py` 的区别只有一条：**这几个不学参数**。
同一类里看时间轴的那个（`resample`）在 `resample.py`，它另有一套桶宽与时区口径。
"""

import math
from typing import Any, Literal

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
from platform_server.apps.modeling.operators.cleaning_report import (
    CastRun,
    EmptyRun,
    Failed,
    FilterRun,
    HoledRun,
    blame_of,
    cast_blocks,
    empty_blocks,
    failed_of,
    filter_blocks,
    holed_blocks,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_BOOLEAN,
    DTYPE_NUMBER,
    DTYPE_STRING,
    CellValue,
    Frame,
    frame_input,
    null_ratio_of,
    numbers_of,
    select_rows,
    with_column_cast,
    without_columns,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock

type CastTarget = Literal["number", "bool", "string"]
# 转不动时的处置。⚠ coerce 那一档把转不动的格子变成空值，它的下游通常要接一个
# 填缺失——不然 `matrix_of` 会在那一行上抛
type CastErrorAction = Literal["coerce", "error"]

_DTYPE_OF: dict[str, str] = {
    "number": DTYPE_NUMBER,
    "bool": DTYPE_BOOLEAN,
    "string": DTYPE_STRING,
}
# 认得出的真假文本，全小写比对
_TRUTHY: dict[str, bool] = {
    "true": True,
    "false": False,
    "1": True,
    "0": False,
    "yes": True,
    "no": False,
}


class CastTypeConfig(OperatorConfig):
    """类型归一的参数。"""

    columns: list[str] = column_field(
        title="处理列",
        description="留空时不转换任何列",
        default_factory=list[str],
    )
    to: CastTarget = Field(
        default="number",
        title="目标数据类型",
        description="number=数值；bool=布尔值；string=文本",
    )
    on_error: CastErrorAction = Field(
        default="coerce",
        title="转换失败处理方式",
        description="coerce=设为空值；error=报错并停止",
    )


@register_operator
class CastType(OperatorBase):
    """把几列的类型统一成一种。"""

    CODE = "cast_type"
    NAME = "类型归一"
    DESCRIPTION = "将所选列转换为数值、布尔值或文本"
    CATEGORY = "preprocess"
    ICON = "type"
    CONFIG_MODEL = CastTypeConfig
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._cast: CastRun | None = None

    @property
    def _config(self) -> CastTypeConfig:
        # pragma 理由 —— 参数由注册表按算子造，型别不会错
        if not isinstance(self.config, CastTypeConfig):  # pragma: no cover
            raise OperatorError("类型归一拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """逐列转类型，**列定义上的类型跟着改**。

        ⚠ 只换值不改列定义的话，下游 `numbers_of` 仍按旧类型判，一列刚转好的
        数值会被当成文本拒掉。
        Args: inputs。
        """
        config = self._config
        source = frame_input(inputs, "frame")
        frame = source
        failed: dict[str, Failed] = {}
        for key in config.columns:
            values = frame.values_of(key)
            cast = [
                _cast_one(value, config.to, config.on_error, key)
                for value in values
            ]
            failed[key] = failed_of(values, cast)
            frame = with_column_cast(frame, key, cast, _DTYPE_OF[config.to])
        self._cast = CastRun(
            before=source,
            after=frame,
            failed=failed,
            target=config.to,
            on_error=config.on_error,
        )
        return {"frame": frame}

    def report(self) -> tuple[ReportBlock, ...]:
        """类型归一的三块：转不动的格、类型对照、空值率前后。"""
        return () if self._cast is None else cast_blocks(self._cast)


type DropAxis = Literal["row", "col"]
type DropHow = Literal["any", "all"]


class DropMissingConfig(OperatorConfig):
    """丢缺失的参数。⚠ `how` 只管丢行，`max_null_ratio` 只管丢列。"""

    axis: DropAxis = Field(
        default="row",
        title="删除对象",
        description="row=含缺失值的行；col=空值率超限的列",
    )
    how: DropHow = Field(
        default="any",
        title="行删除条件",
        description="any=任一判定列为空；all=全部判定列为空",
        json_schema_extra={"x-dt-visible-when": {"axis": ["row"]}},
    )
    subset: list[str] = column_field(
        title="判定列",
        description="留空时检查全部列",
        default_factory=list[str],
    )
    max_null_ratio: float = Field(
        default=0.5,
        ge=0.0,
        le=1.0,
        title="列空值率上限",
        description="仅对按列删除生效，空值率超过上限时删除该列",
        json_schema_extra={"x-dt-visible-when": {"axis": ["col"]}},
    )


@register_operator
class DropMissing(OperatorBase):
    """把缺失太多的行或列去掉。"""

    CODE = "drop_missing"
    NAME = "删除缺失记录或列"
    DESCRIPTION = "按缺失值条件删除行，或按空值率上限删除列"
    CATEGORY = "preprocess"
    ICON = "trash"
    CONFIG_MODEL = DropMissingConfig
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    # ⚠ 丢列那一档不改行数，但类变量是静态的、看不见参数：往严了声明。代价是
    # 它插不进「带拟合的算子 → 切分」之间，而那个位置本来也不该丢缺失
    CHANGES_ROW_COUNT = True
    # 推理时只有一行：丢行等于把这次预测丢掉，丢列等于按一行的空值率判——都不对
    ENABLED_IN_SERVING = False

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._holed: HoledRun | None = None
        self._empty: EmptyRun | None = None

    @property
    def _config(self) -> DropMissingConfig:
        # pragma 理由 —— 参数由注册表按算子造，型别不会错
        if not isinstance(self.config, DropMissingConfig):  # pragma: no cover
            raise OperatorError("丢缺失拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """丢行不改列集；丢列**静态推不出来**——丢谁取决于数据，不取决于参数。

        Args: config, inputs。
        """
        if isinstance(config, DropMissingConfig) and config.axis == "col":
            return {"frame": None}
        return {"frame": inputs.get("frame")}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """按参数丢行或丢列。丢光了就报错，不交一份空帧下去。

        Args: inputs。
        """
        frame = frame_input(inputs, "frame")
        if self._config.axis == "col":
            return {"frame": self._without_empty_columns(frame)}
        return {"frame": self._without_holed_rows(frame)}

    def report(self) -> tuple[ReportBlock, ...]:
        """丢行档讲行数账与判据列空值率，丢列档讲列数账、丢了谁、空值率对阈值。"""
        if self._holed is not None:
            return holed_blocks(self._holed)
        return () if self._empty is None else empty_blocks(self._empty)

    def _without_empty_columns(self, frame: Frame) -> Frame:
        limit = self._config.max_null_ratio
        keys = self._config.subset or list(frame.keys)
        for key in keys:
            frame.position_of(key)
        ratios = {key: null_ratio_of(frame, key) for key in keys}
        dropped = tuple(key for key, ratio in ratios.items() if ratio > limit)
        kept = without_columns(frame, dropped)
        if not kept.columns:
            raise OperatorError(f"每一列的空值率都超过了 {limit}，一列都没剩")
        self._empty = EmptyRun(
            before=frame,
            after=kept,
            ratios=ratios,
            removed=dropped,
            limit=limit,
        )
        return kept

    def _without_holed_rows(self, frame: Frame) -> Frame:
        keys = self._config.subset or list(frame.keys)
        positions = [frame.position_of(key) for key in keys]
        kept = [
            index
            for index, row in enumerate(frame.rows)
            if not _is_holed(row, positions, self._config.how)
        ]
        if not kept:
            raise OperatorError("按这个判据每一行都被丢掉了，没有数据能往下走")
        picked = select_rows(frame, kept)
        self._holed = HoledRun(
            before=frame,
            after=picked,
            watched=tuple(keys),
            blame=blame_of(frame, keys, frozenset(kept)),
            is_any=self._config.how == "any",
        )
        return picked


# 闭合的比较运算。⚠ 这里**不许**变成一段表达式：那是一个任意代码执行面
# （docs/MODELING_DESIGN.md §9.3 防线②）
type CompareOp = Literal[
    "eq", "ne", "gt", "gte", "lt", "lte", "is_blank", "not_blank"
]
# 不看比较值的那两档
_BLANK_OPS = ("is_blank", "not_blank")


class FilterRowsConfig(OperatorConfig):
    """条件过滤的参数：一列 + 一个运算 + 一个值，三样都是闭合的。"""

    column: str = column_field(
        title="筛选列", description="使用该列的值判断是否满足筛选条件"
    )
    op: CompareOp = Field(
        default="gte",
        title="比较运算符",
        description=(
            "eq=等于；ne=不等于；gt=大于；gte=大于等于；lt=小于；"
            "lte=小于等于；is_blank=为空；not_blank=非空"
        ),
    )
    value: float = Field(
        default=0.0,
        title="比较值",
        description="选择“为空”或“非空”时无需填写",
        json_schema_extra={
            "x-dt-visible-when": {"op": ["eq", "ne", "gt", "gte", "lt", "lte"]}
        },
    )


@register_operator
class FilterRows(OperatorBase):
    """只留下符合条件的行。"""

    CODE = "filter_rows"
    NAME = "条件过滤"
    DESCRIPTION = "仅保留指定列满足筛选条件的行"
    CATEGORY = "preprocess"
    ICON = "list-checks"
    CONFIG_MODEL = FilterRowsConfig
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    CHANGES_ROW_COUNT = True
    # 推理时只有一行，筛掉它等于这次预测算不出数
    ENABLED_IN_SERVING = False

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._filtered: FilterRun | None = None

    @property
    def _config(self) -> FilterRowsConfig:
        # pragma 理由 —— 参数由注册表按算子造，型别不会错
        if not isinstance(self.config, FilterRowsConfig):  # pragma: no cover
            raise OperatorError("条件过滤拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """筛行。一行都不剩就报错，不交一份空帧下去。

        Args: inputs。
        """
        config = self._config
        frame = frame_input(inputs, "frame")
        # 布尔列直接读值，交给 `_keeps` 当 0/1 比；文本列仍由 `numbers_of` 拒
        values = (
            frame.values_of(config.column)
            if config.op in _BLANK_OPS
            or frame.column_of(config.column).dtype == DTYPE_BOOLEAN
            else numbers_of(frame, config.column)
        )
        kept = [
            index
            for index, value in enumerate(values)
            if _keeps(value, config.op, config.value)
        ]
        if not kept:
            raise OperatorError(
                f"按这个条件筛下来一行都不剩，请放宽「{config.column}」那一条"
            )
        picked = select_rows(frame, kept)
        blanks = {index for index, value in enumerate(values) if value is None}
        self._filtered = FilterRun(
            before=frame,
            after=picked,
            column=config.column,
            blanks=len(blanks),
            dropped_blank=len(blanks - set(kept)),
            threshold=config.value,
            is_blank_judge=config.op in _BLANK_OPS,
        )
        return {"frame": picked}

    def report(self) -> tuple[ReportBlock, ...]:
        """条件过滤的两块：行数账（含因空丢弃）、判据列的分布与阈值线。"""
        return () if self._filtered is None else filter_blocks(self._filtered)


def _cast_one(
    value: CellValue, target: CastTarget, on_error: CastErrorAction, key: str
) -> CellValue:
    """把一个格子转成目标类型。转不动时按参数放过或报错。

    Args: value, target, on_error, key。
    """
    if value is None:
        return None
    converted = _converted(value, target)
    if converted is None and on_error == "error":
        raise OperatorError(f"列「{key}」里的「{value}」转不成{target}")
    return converted


def _converted(value: CellValue, target: CastTarget) -> CellValue:
    """转得动就给结果，转不动给 `None`。

    Args: value, target。
    """
    if target == "string":
        return str(value)
    if target == "bool":
        return _as_bool(value)
    return _as_float(value)


def _as_bool(value: CellValue) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int | float)):
        return value != 0
    return _TRUTHY.get(str(value).strip().lower())


def _as_float(value: CellValue) -> float | None:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    try:
        converted = (
            float(value)
            if isinstance(value, (int | float))
            else float(str(value))
        )
    except (ValueError, OverflowError):
        return None
    return converted if math.isfinite(converted) else None


def _is_holed(
    row: tuple[CellValue, ...], positions: list[int], how: DropHow
) -> bool:
    """这一行按判据算不算「缺失」。

    Args: row, positions, how。
    """
    blanks = [row[position] is None for position in positions]
    return all(blanks) if how == "all" else any(blanks)


def _keeps(value: CellValue, op: CompareOp, threshold: float) -> bool:
    """这一行留不留。

    ⚠ 空值在比较那几档里一律**不留**：拿它当 0 去比会静默把「没测到」当成一个
    真实取值，而那正是台账那边一路守着不许 coalesce 的东西。
    Args: value, op, threshold。
    """
    if op == "is_blank":
        return value is None
    if op == "not_blank":
        return value is not None
    if value is None or isinstance(value, str):
        return False
    return _compare(float(value), op, threshold)


def _compare(value: float, op: CompareOp, threshold: float) -> bool:
    """六档数值比较。

    Args: value, op, threshold。
    """
    if op == "eq":
        return value == threshold
    if op == "ne":
        return value != threshold
    if op == "gt":
        return value > threshold
    if op == "gte":
        return value >= threshold
    if op == "lt":
        return value < threshold
    return value <= threshold
