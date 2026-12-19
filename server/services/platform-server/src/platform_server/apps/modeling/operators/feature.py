"""特征工程算子：标准化与独热编码。

两个都在训练行上学一份参数、推理时回灌——拿推理那一行现学，尺度就是那个值
本身、类目就是那一个，而每一列看着都正常。
"""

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
# 训练行上只有一个取值时的处置。skip 那一档不给这列记尺度，推理时也就跟着不缩放
type ConstantColumnAction = Literal["error", "skip"]

# 尺度为 0 的列（整列同一个值）除不得。⚠ 这一条在**拟合期**就要拒绝，
# 不能留到推理期才抛：那样模型训出来了、上线才炸（docs/MODELING_DESIGN.md §7.3）
_ZERO_SCALE = 0.0


class StandardizeConfig(OperatorConfig):
    """标准化的参数。"""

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
    """把数值列压到同一尺度，尺度参数训练时学、推理时回灌。"""

    CODE = "standardize"
    NAME = "标准化"
    DESCRIPTION = "通过标准化或归一化统一数值列的尺度"
    CATEGORY = "feature"
    ICON = "ruler"
    CONFIG_MODEL = StandardizeConfig
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    REQUIRES_FIT = True

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._is_loaded = False
        self._scales: dict[str, dict[str, float]] = {}
        self._fit_rows: dict[str, int] = {}
        self._ran: ScaleRun | None = None

    @property
    def _config(self) -> StandardizeConfig:
        # pragma 理由 —— 参数由注册表按算子造，型别不会错
        if not isinstance(self.config, StandardizeConfig):  # pragma: no cover
            raise OperatorError("标准化拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """训练时按训练行算尺度，推理时用回灌的那份。

        Args: inputs。
        """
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
        """标准化的三块：换了多少个数、逐列尺度表、缩放前分布。"""
        return () if self._ran is None else scale_blocks(self._ran)

    def _recorded(
        self, source: Frame, scaled: Frame, keys: tuple[str, ...], rows: int
    ) -> ScaleRun:
        """把这一步学尺度的经过留给 `report()`。

        Args: source, scaled, keys, rows。
        """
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
        """常量列选了跳过时，所选列全是常量就一列都不缩放。Args: config。"""
        return (
            isinstance(config, StandardizeConfig)
            and config.on_constant_column == "skip"
        )

    def dump_fitted(self) -> dict[str, Any] | None:
        """按列 key 建键的尺度参数。"""
        return {key: dict(value) for key, value in self._scales.items()}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """回灌尺度参数。

        Args: params。
        """
        self.validate_fitted(params)
        self._scales = {
            key: _scale_entry(key, value) for key, value in params.items()
        }
        self._is_loaded = True

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """尺度参数必须是「列 key → {center, scale}」且 scale 不为 0。

        ⚠ 严格度与 `dump_fitted` 对齐：拟合期已经拒过尺度为 0 的列，这里不会
        比那边更严。
        Args: params。
        """
        for key, value in params.items():
            scale = _scale_entry(key, value)
            if scale["scale"] == _ZERO_SCALE:
                raise OperatorError(f"列「{key}」的尺度为 0")

    def _fits(self, train: Frame, keys: tuple[str, ...]) -> None:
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
        scale = self._scales[key]
        center, span = scale["center"], scale["scale"]
        return [
            None if value is None else (value - center) / span
            for value in numbers_of(frame, key)
        ]


def _rescaled(frame: Frame, key: str, values: list[CellValue]) -> Frame:
    """换掉一列的取值**并清掉它的单位**，其余原样。

    ⚠ 缩放出来的数没有量纲：只换值不动列定义的话，那一列还顶着「℃」，界面照旧
    把 z 分数当温度印（docs/MODELING_RESULT_VIEW_DESIGN.md 的 D-9）。
    Args: frame, key, values。
    """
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
    """把一份落库的尺度参数还原成两个数；形状不对即抛。

    Args: key, raw。
    """
    if not isinstance(raw, dict):
        raise OperatorError(f"列「{key}」的尺度参数形状不对")
    entry = cast("dict[str, object]", raw)
    if set(entry) != {"center", "scale"}:
        raise OperatorError(f"列「{key}」的尺度参数缺 center / scale")
    return {name: float(str(entry[name])) for name in ("center", "scale")}


def _scale_of(method: ScaleMethod, present: list[float]) -> dict[str, float]:
    """一列的中心与尺度。整列同一个值时 scale 为 0，由调用方决定怎么处置。

    Args: method, present。
    """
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


# 一列最多编出多少个类目。⚠ 必须封顶：一列高基数的文本能把帧撑成上万列，
# 而每一列都要参与拟合
DEFAULT_MAX_CATEGORIES = 20
MAX_CATEGORIES_LIMIT = 200
# 编出来的列名接法：`原列名=类目`
CATEGORY_JOINER = "="
# 类别超限处理方式的处置。keep_top 只留最常见的那几个，其余落全零
type ManyCategoriesAction = Literal["error", "keep_top"]


class OneHotConfig(OperatorConfig):
    """独热编码的参数。"""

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
    """把类目列编成一组 0/1 列。

    ⚠ 类目在**训练行**上定，推理时回灌：拿推理那一行现定类目，编出来的列名与
    训练时对不上，而每一列看着都正常。
    ⚠ 推理时遇到没见过的类目**落全零**，不报错：线上出现新类目是常态，为此拒绝
    整次预测比给一个「哪一类都不是」的编码更糟。
    """

    CODE = "one_hot"
    NAME = "独热编码"
    DESCRIPTION = "根据训练样本中的类别生成对应的二元特征列"
    CATEGORY = "feature"
    ICON = "layout-grid"
    CONFIG_MODEL = OneHotConfig
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    REQUIRES_FIT = True

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._is_loaded = False
        self._categories: dict[str, list[str]] = {}
        self._ranked: dict[str, list[tuple[str, int]]] = {}
        self._ran: OneHotRun | None = None

    @property
    def _config(self) -> OneHotConfig:
        # pragma 理由 —— 参数由注册表按算子造，型别不会错
        if not isinstance(self.config, OneHotConfig):  # pragma: no cover
            raise OperatorError("独热编码拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """编出来几列**静态推不出来**——取决于数据里有哪些类目。

        ⚠ 声明成「原样透传」的话，下游的列候选里会留着已经被编掉的原列，而它
        在帧上已经不存在了。发布期那一侧不靠这条声明，靠训练时实际流过的列（D3）。
        Args: config, inputs。
        """
        del config, inputs
        return {"frame": None}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """训练时按训练行定类目，推理时用回灌的那份。

        Args: inputs。
        """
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
        """独热编码的三块：列 diff、类目命中、逐列类目账。"""
        return () if self._ran is None else one_hot_blocks(self._ran)

    def _recorded(self, source: Frame, encoded: Frame, rows: int) -> OneHotRun:
        """把这一步定类目的经过留给 `report()`。

        Args: source, encoded, rows。
        """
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
        """未选列或仅含目标列时允许空类目表。Args: config。"""
        return isinstance(config, OneHotConfig)

    def dump_fitted(self) -> dict[str, Any] | None:
        """按列 key 建键的类目清单，顺序即编码顺序。"""
        return {key: list(value) for key, value in self._categories.items()}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """回灌类目清单。

        Args: params。
        """
        self.validate_fitted(params)
        self._categories = {
            key: [str(item) for item in cast("list[object]", value)]
            for key, value in params.items()
        }
        self._is_loaded = True

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """类目必须是「列 key → 一串不重样的文本」。

        Args: params。
        """
        for key, value in params.items():
            if not isinstance(value, list) or not value:
                raise OperatorError(f"列「{key}」没有类目")
            items = [str(item) for item in cast("list[object]", value)]
            if len(set(items)) != len(items):
                raise OperatorError(f"列「{key}」的类目有重复")

    def _fits(self, train: Frame) -> None:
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
    """训练行上出现过的类目与频次，按出现次数从多到少；同频按字典序。

    ⚠ 顺序必须是确定的：按集合迭代顺序取，同一份数据在不同进程上会编出不同的
    列名，而两次训练各自看着都对。
    ⚠ 频次跟着类目一起回来：只回名字的话，「这个类目在训练行上见过几次」在讲解
    那一侧就得再数一遍，两份早晚会漂。
    Args: train, key。
    """
    counts: dict[str, int] = {}
    for value in train.values_of(key):
        if value is None:
            continue
        counts[str(value)] = counts.get(str(value), 0) + 1
    names = sorted(counts, key=lambda item: (-counts[item], item))
    return [(name, counts[name]) for name in names]


def _encoded(frame: Frame, key: str, categories: list[str]) -> Frame:
    """把一列换成一组 0/1 列，原列去掉。

    Args: frame, key, categories。
    """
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
    """编出来的列名撞上已有的列就当场说清楚。

    Args: frame, made.
    """
    taken = set(frame.keys) & {column.key for column in made}
    if taken:
        raise OperatorError(f"编出来的列名已经有了：{'、'.join(sorted(taken))}")


def _flags(value: CellValue, categories: list[str]) -> tuple[CellValue, ...]:
    """一格类目编成一串 0/1。没见过的类目落全零。

    Args: value, categories。
    """
    text = None if value is None else str(value)
    return tuple(1.0 if text == category else 0.0 for category in categories)
