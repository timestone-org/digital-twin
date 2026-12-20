"""提供类型归一、缺失删除与条件过滤等数据清洗算子。"""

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

# 目标类型与失败处置方式
type CastTarget = Literal["number", "bool", "string"]
type CastErrorAction = Literal["coerce", "error"]

_DTYPE_OF: dict[str, str] = {  # 目标类型到列类型标识的映射
    "number": DTYPE_NUMBER,
    "bool": DTYPE_BOOLEAN,
    "string": DTYPE_STRING,
}
_TRUTHY: dict[str, bool] = {  # 可识别的布尔文本取值映射
    "true": True,
    "false": False,
    "1": True,
    "0": False,
    "yes": True,
    "no": False,
}


class CastTypeConfig(OperatorConfig):
    """描述类型归一算子的目标列、目标类型与失败策略。"""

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
    """将所选列转换为统一的目标数据类型。"""

    CODE = "cast_type"  # 算子唯一编码
    NAME = "类型归一"  # 算子显示名称
    DESCRIPTION = "将所选列转换为数值、布尔值或文本"  # 算子功能简介
    CATEGORY = "preprocess"  # 算子所属分类
    ICON = "type"  # 算子面板图标名
    CONFIG_MODEL = CastTypeConfig  # 算子参数模型
    # 输入端口
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)

    def __init__(self, config: OperatorConfig) -> None:
        """初始化类型归一算子。Args: config。"""
        super().__init__(config)
        self._cast: CastRun | None = None

    @property
    def _config(self) -> CastTypeConfig:
        """返回经类型校验的类型归一配置。"""
        if not isinstance(self.config, CastTypeConfig):  # pragma: no cover  # 注册表构造  # noqa: E501  # fmt: skip
            raise OperatorError("类型归一拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """转换所选列的数据类型并更新列类型定义。Args: inputs。"""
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
        """生成类型归一的转换统计与分布报告块。"""
        return () if self._cast is None else cast_blocks(self._cast)


type DropAxis = Literal["row", "col"]
type DropHow = Literal["any", "all"]


class DropMissingConfig(OperatorConfig):
    """描述删除缺失行或列的判定范围与阈值配置。"""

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
    """按缺失条件删除行或按空值率上限删除列。"""

    CODE = "drop_missing"  # 算子唯一编码
    NAME = "删除缺失记录或列"  # 算子显示名称
    DESCRIPTION = "按缺失值条件删除行，或按空值率上限删除列"  # 算子功能简介
    CATEGORY = "preprocess"  # 算子所属分类
    ICON = "trash"  # 算子面板图标名
    CONFIG_MODEL = DropMissingConfig  # 算子参数模型
    # 输入端口
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    CHANGES_ROW_COUNT = True  # 会改变输出行数
    ENABLED_IN_SERVING = False  # 推理阶段不启用

    def __init__(self, config: OperatorConfig) -> None:
        """初始化删除缺失算子。Args: config。"""
        super().__init__(config)
        self._holed: HoledRun | None = None
        self._empty: EmptyRun | None = None

    @property
    def _config(self) -> DropMissingConfig:
        """返回经类型校验的删除缺失配置。"""
        if not isinstance(self.config, DropMissingConfig):  # pragma: no cover  # 注册表构造  # noqa: E501  # fmt: skip
            raise OperatorError("丢缺失拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """推断删除缺失后的输出列名，按列删除时无法静态确定。

        Args: config, inputs。
        """
        if isinstance(config, DropMissingConfig) and config.axis == "col":
            return {"frame": None}
        return {"frame": inputs.get("frame")}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """按配置删除缺失行或空值率超限列。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        if self._config.axis == "col":
            return {"frame": self._without_empty_columns(frame)}
        return {"frame": self._without_holed_rows(frame)}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成删除缺失的统计与空值率报告块。"""
        if self._holed is not None:
            return holed_blocks(self._holed)
        return () if self._empty is None else empty_blocks(self._empty)

    def _without_empty_columns(self, frame: Frame) -> Frame:
        """删除空值率超过上限的列。Args: frame。"""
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
        """按缺失判定条件删除行。Args: frame。"""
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


# 支持的闭合比较运算符集合
type CompareOp = Literal[
    "eq", "ne", "gt", "gte", "lt", "lte", "is_blank", "not_blank"
]
_BLANK_OPS = ("is_blank", "not_blank")  # 无需比较值的空值判定运算


class FilterRowsConfig(OperatorConfig):
    """描述条件过滤算子的目标列、运算符与比较值。"""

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
    """仅保留指定列满足筛选条件的行。"""

    CODE = "filter_rows"  # 算子唯一编码
    NAME = "条件过滤"  # 算子显示名称
    DESCRIPTION = "仅保留指定列满足筛选条件的行"  # 算子功能简介
    CATEGORY = "preprocess"  # 算子所属分类
    ICON = "list-checks"  # 算子面板图标名
    CONFIG_MODEL = FilterRowsConfig  # 算子参数模型
    # 输入端口
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    CHANGES_ROW_COUNT = True  # 会改变输出行数
    ENABLED_IN_SERVING = False  # 推理阶段不启用

    def __init__(self, config: OperatorConfig) -> None:
        """初始化条件过滤算子。Args: config。"""
        super().__init__(config)
        self._filtered: FilterRun | None = None

    @property
    def _config(self) -> FilterRowsConfig:
        """返回经类型校验的条件过滤配置。"""
        if not isinstance(self.config, FilterRowsConfig):  # pragma: no cover  # 注册表构造  # noqa: E501  # fmt: skip
            raise OperatorError("条件过滤拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """按条件筛选输入帧的行并报错拒绝空结果。Args: inputs。"""
        config = self._config
        frame = frame_input(inputs, "frame")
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
        """生成条件过滤的行数与分布报告块。"""
        return () if self._filtered is None else filter_blocks(self._filtered)


def _cast_one(
    value: CellValue, target: CastTarget, on_error: CastErrorAction, key: str
) -> CellValue:
    """将单个单元格值转换为目标类型。Args: value, target, on_error, key。"""
    if value is None:
        return None
    converted = _converted(value, target)
    if converted is None and on_error == "error":
        raise OperatorError(f"列「{key}」里的「{value}」转不成{target}")
    return converted


def _converted(value: CellValue, target: CastTarget) -> CellValue:
    """按目标类型尝试转换值，失败时返回 None。Args: value, target。"""
    if target == "string":
        return str(value)
    if target == "bool":
        return _as_bool(value)
    return _as_float(value)


def _as_bool(value: CellValue) -> bool | None:
    """将单元格值尝试转换为布尔值。Args: value。"""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int | float)):
        return value != 0
    return _TRUTHY.get(str(value).strip().lower())


def _as_float(value: CellValue) -> float | None:
    """将单元格值尝试转换为有限浮点数。Args: value。"""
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
    """判断行在指定列上是否满足缺失条件。Args: row, positions, how。"""
    blanks = [row[position] is None for position in positions]
    return all(blanks) if how == "all" else any(blanks)


def _keeps(value: CellValue, op: CompareOp, threshold: float) -> bool:
    """判断单个取值是否满足过滤条件。Args: value, op, threshold。"""
    if op == "is_blank":
        return value is None
    if op == "not_blank":
        return value is not None
    if value is None or isinstance(value, str):
        return False
    return _compare(float(value), op, threshold)


def _compare(value: float, op: CompareOp, threshold: float) -> bool:
    """执行数值比较运算。Args: value, op, threshold。"""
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
