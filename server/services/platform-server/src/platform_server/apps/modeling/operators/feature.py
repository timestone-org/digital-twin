"""特征工程算子：提供数值列标准化与类目列独热编码能力。"""

from dataclasses import replace
from typing import Any, Literal, cast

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
from platform_server.apps.modeling.operators.featureblocks import (
    OneHotRun,
    ScaleRun,
    one_hot_blocks,
    scale_blocks,
)
from platform_server.apps.modeling.operators.fitting import (
    PLAN_TARGET,
    fit_columns,
    training_frame,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    ROLE_FEATURE,
    ROLE_TARGET,
    CellValue,
    Frame,
    FrameColumn,
    frame_input,
    numbers_of,
    with_column_values,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock

type ScaleMethod = Literal["zscore", "minmax"]
type ConstantColumnAction = Literal["error", "skip"]  # 常量列处理策略

_ZERO_SCALE = 0.0  # 零尺度判定阈值


class StandardizeConfig(OperatorConfig):
    """标准化算子的配置参数。"""

    method: ScaleMethod = Field(
        default="zscore",
        title="标准化方式",
        description="zscore=Z 分数标准化；minmax=最小值与最大值归一化",
    )
    columns: list[str] = column_field(
        title="处理列",
        description="留空表示除目标列外的全部数值列",
        default_factory=list[str],
    )
    on_constant_column: ConstantColumnAction = Field(
        default="error",
        title="常量列处理方式",
        description="error=报错并停止；skip=保留原值",
    )


@register_operator
class Standardize(OperatorBase):
    """按训练分布统一数值列尺度并支持推理复用。"""

    CODE = "standardize"  # 算子编码
    NAME = "标准化"  # 算子显示名
    DESCRIPTION = "通过标准化或归一化统一数值列的尺度"  # 算子描述
    CATEGORY = "feature"  # 算子分类
    ICON = "ruler"  # 算子图标
    CONFIG_MODEL = StandardizeConfig  # 参数模型
    # 输入端口定义
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口定义
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    REQUIRES_FIT = True  # 是否需要拟合

    def __init__(self, config: OperatorConfig) -> None:
        """初始化标准化算子实例。Args: config。"""
        super().__init__(config)
        self._is_loaded = False
        self._scales: dict[str, dict[str, float]] = {}
        self._fit_rows: dict[str, int] = {}
        self._ran: ScaleRun | None = None

    @property
    def _config(self) -> StandardizeConfig:
        """获取已校验的标准化配置。"""
        if not isinstance(
            self.config, StandardizeConfig
        ):  # pragma: no cover  # 注册表保证参数类型
            raise OperatorError("标准化拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """执行标准化拟合或转换。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        keys = (
            tuple(self._scales)
            if self._is_loaded
            else fit_columns(frame, self._config.columns, self.split_plan)
        )
        train = (
            None if self._is_loaded else training_frame(frame, self.split_plan)
        )
        if train is not None:
            self._fits(train, keys)
        scaled = frame
        for key in self._scales:
            scaled = _rescaled(scaled, key, self._scaled(scaled, key))
        if train is not None:
            self._ran = self._recorded(frame, scaled, keys, train.row_count)
        return {"frame": scaled}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成标准化结果报告块。"""
        return () if self._ran is None else scale_blocks(self._ran)

    def _recorded(
        self, source: Frame, scaled: Frame, keys: tuple[str, ...], rows: int
    ) -> ScaleRun:
        """记录本次标准化执行摘要。Args: source, scaled, keys, rows。"""
        return ScaleRun(
            source=source,
            result=scaled,
            keys=keys,
            scales={key: dict(value) for key, value in self._scales.items()},
            fit_rows=dict(self._fit_rows),
            train_rows=rows,
            method=self._config.method,
        )

    @classmethod
    def accepts_empty_fit(cls, config: OperatorConfig) -> bool:
        """判断当前配置是否允许空拟合结果。Args: config。"""
        return (
            isinstance(config, StandardizeConfig)
            and config.on_constant_column == "skip"
        )

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出各列的尺度参数。"""
        return {key: dict(value) for key, value in self._scales.items()}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已保存的尺度参数。Args: params。"""
        self.validate_fitted(params)
        self._scales = {
            key: _scale_entry(key, value) for key, value in params.items()
        }
        self._is_loaded = True

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验尺度参数结构与有效性。Args: params。"""
        for key, value in params.items():
            scale = _scale_entry(key, value)
            if scale["scale"] == _ZERO_SCALE:
                raise OperatorError(f"列「{key}」的尺度为 0")

    def _fits(self, train: Frame, keys: tuple[str, ...]) -> None:
        """在训练样本上拟合各列尺度参数。Args: train, keys。"""
        config = self._config
        for key in keys:
            present = [
                value for value in numbers_of(train, key) if value is not None
            ]
            self._fit_rows[key] = len(present)
            if not present:
                raise OperatorError(f"列「{key}」在训练行上整列都是空值")
            scale = _scale_of(config.method, present)
            if scale["scale"] != _ZERO_SCALE:
                self._scales[key] = scale
            elif config.on_constant_column != "skip":
                raise OperatorError(
                    f"列「{key}」在训练行上只有一个取值，标准化会除以 0，"
                    "请把这一列从这一步里去掉"
                )

    def _scaled(self, frame: Frame, key: str) -> list[CellValue]:
        """按已拟合尺度转换指定列取值。Args: frame, key。"""
        scale = self._scales[key]
        center, span = scale["center"], scale["scale"]
        return [
            None if value is None else (value - center) / span
            for value in numbers_of(frame, key)
        ]


def _rescaled(frame: Frame, key: str, values: list[CellValue]) -> Frame:
    """更新指定列取值并清除其原有单位。Args: frame, key, values。"""
    scaled = with_column_values(frame, key, values)
    position = scaled.position_of(key)
    return replace(
        scaled,
        columns=(
            *scaled.columns[:position],
            replace(scaled.columns[position], unit=""),
            *scaled.columns[position + 1 :],
        ),
    )


def _scale_entry(key: str, raw: object) -> dict[str, float]:
    """解析并校验单列尺度参数。Args: key, raw。"""
    if not isinstance(raw, dict):
        raise OperatorError(f"列「{key}」的尺度参数形状不对")
    entry = cast("dict[str, object]", raw)
    if set(entry) != {"center", "scale"}:
        raise OperatorError(f"列「{key}」的尺度参数缺 center / scale")
    return {name: float(str(entry[name])) for name in ("center", "scale")}


def _scale_of(method: ScaleMethod, present: list[float]) -> dict[str, float]:
    """计算指定列的中心与尺度值。Args: method, present。"""
    if method == "minmax":
        low, high = min(present), max(present)
        center, span = low, high - low
    else:
        center = sum(present) / len(present)
        variance = sum((value - center) ** 2 for value in present) / len(
            present
        )
        span = variance**0.5
    return {"center": center, "scale": span}


DEFAULT_MAX_CATEGORIES = 20  # 默认单列类别上限
MAX_CATEGORIES_LIMIT = 200  # 允许配置的类别上限最大值
CATEGORY_JOINER = "="  # 编码列名连接符
type ManyCategoriesAction = Literal["error", "keep_top"]  # 类别超限处理策略


class OneHotConfig(OperatorConfig):
    """独热编码算子的配置参数。"""

    columns: list[str] = column_field(
        title="编码列",
        description="留空时不对任何列编码",
        default_factory=list[str],
    )
    max_categories: int = Field(
        default=DEFAULT_MAX_CATEGORIES,
        ge=2,
        le=MAX_CATEGORIES_LIMIT,
        title="单列类别数上限",
        description="超过上限时应用下方的处理方式",
    )
    on_many_categories: ManyCategoriesAction = Field(
        default="error",
        title="类别超限处理方式",
        description="error=报错并停止；keep_top=保留高频类别，其余编码为全零",
    )


@register_operator
class OneHot(OperatorBase):
    """将类目列编码为二元特征列并支持推理复用。"""

    CODE = "one_hot"  # 算子编码
    NAME = "独热编码"  # 算子显示名
    DESCRIPTION = "根据训练样本中的类别生成对应的二元特征列"  # 算子描述
    CATEGORY = "feature"  # 算子分类
    ICON = "layout-grid"  # 算子图标
    CONFIG_MODEL = OneHotConfig  # 参数模型
    # 输入端口定义
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口定义
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    REQUIRES_FIT = True  # 是否需要拟合

    def __init__(self, config: OperatorConfig) -> None:
        """初始化独热编码算子实例。Args: config。"""
        super().__init__(config)
        self._is_loaded = False
        self._categories: dict[str, list[str]] = {}
        self._ranked: dict[str, list[tuple[str, int]]] = {}
        self._ran: OneHotRun | None = None

    @property
    def _config(self) -> OneHotConfig:
        """获取已校验的独热编码配置。"""
        if not isinstance(
            self.config, OneHotConfig
        ):  # pragma: no cover  # 注册表保证参数类型
            raise OperatorError("独热编码拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明静态输出列信息为未知。Args: config, inputs。"""
        del config, inputs
        return {"frame": None}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """执行独热编码拟合或转换。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        train = (
            None if self._is_loaded else training_frame(frame, self.split_plan)
        )
        if train is not None:
            self._fits(train)
        encoded = frame
        for key in self._categories:
            encoded = _encoded(encoded, key, self._categories[key])
        if train is not None:
            self._ran = self._recorded(frame, encoded, train.row_count)
        return {"frame": encoded}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成独热编码结果报告块。"""
        return () if self._ran is None else one_hot_blocks(self._ran)

    def _recorded(self, source: Frame, encoded: Frame, rows: int) -> OneHotRun:
        """记录本次独热编码执行摘要。Args: source, encoded, rows。"""
        return OneHotRun(
            source=source,
            result=encoded,
            keys=tuple(self._config.columns),
            categories={
                key: list(value) for key, value in self._categories.items()
            },
            ranked={key: list(value) for key, value in self._ranked.items()},
            train_rows=rows,
        )

    @classmethod
    def accepts_empty_fit(cls, config: OperatorConfig) -> bool:
        """判断当前配置是否允许空拟合结果。Args: config。"""
        return isinstance(config, OneHotConfig)

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出各列已拟合的有序类别列表。"""
        return {key: list(value) for key, value in self._categories.items()}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已保存的类别列表。Args: params。"""
        self.validate_fitted(params)
        self._categories = {
            key: [str(item) for item in cast("list[object]", value)]
            for key, value in params.items()
        }
        self._is_loaded = True

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验类别参数为无重复的非空字符串列表。Args: params。"""
        for key, value in params.items():
            if not isinstance(value, list) or not value:
                raise OperatorError(f"列「{key}」没有类目")
            items = [str(item) for item in cast("list[object]", value)]
            if len(set(items)) != len(items):
                raise OperatorError(f"列「{key}」的类目有重复")

    def _fits(self, train: Frame) -> None:
        """在训练样本上提取并筛选各列类别。Args: train。"""
        config = self._config
        target = (
            None
            if self.split_plan is None
            else self.split_plan.get(PLAN_TARGET)
        )
        for key in config.columns:
            if key == target or train.column_of(key).role == ROLE_TARGET:
                continue
            ranked = _ranked_categories(train, key)
            self._ranked[key] = ranked
            found = [name for name, _ in ranked]
            if len(found) > config.max_categories:
                if config.on_many_categories != "keep_top":
                    raise OperatorError(
                        f"列「{key}」上有 {len(found)} 个类目，超过了上限 "
                        f"{config.max_categories}——请先归并类目，"
                        "或改成只留最常见的那几个"
                    )
                found = found[: config.max_categories]
            if not found:
                raise OperatorError(f"列「{key}」在训练行上一个类目都没有")
            self._categories[key] = found


def _ranked_categories(train: Frame, key: str) -> list[tuple[str, int]]:
    """按频次降序和名称升序返回类别及计数。Args: train, key。"""
    counts: dict[str, int] = {}
    for value in train.values_of(key):
        if value is None:
            continue
        counts[str(value)] = counts.get(str(value), 0) + 1
    names = sorted(counts, key=lambda item: (-counts[item], item))
    return [(name, counts[name]) for name in names]


def _encoded(frame: Frame, key: str, categories: list[str]) -> Frame:
    """将指定类目列替换为二元编码列。Args: frame, key, categories。"""
    values = frame.values_of(key)
    position = frame.position_of(key)
    made = tuple(
        FrameColumn(
            key=f"{key}{CATEGORY_JOINER}{category}",
            name=f"{frame.column_of(key).name}={category}",
            dtype=DTYPE_NUMBER,
            role=ROLE_FEATURE,
        )
        for category in categories
    )
    _refuse_encoded_clashes(frame, made)
    columns = (
        *frame.columns[:position],
        *made,
        *frame.columns[position + 1 :],
    )
    rows = tuple(
        (
            *row[:position],
            *_flags(values[index], categories),
            *row[position + 1 :],
        )
        for index, row in enumerate(frame.rows)
    )
    return replace(frame, columns=columns, rows=rows)


def _refuse_encoded_clashes(
    frame: Frame, made: tuple[FrameColumn, ...]
) -> None:
    """校验生成列名不与现有列冲突。Args: frame, made。"""
    taken = set(frame.keys) & {column.key for column in made}
    if taken:
        raise OperatorError(f"编出来的列名已经有了：{'、'.join(sorted(taken))}")


def _flags(value: CellValue, categories: list[str]) -> tuple[CellValue, ...]:
    """将单个取值编码为二元指示元组。Args: value, categories。"""
    text = None if value is None else str(value)
    return tuple(1.0 if text == category else 0.0 for category in categories)
