"""提供特征筛选与主成分降维两类特征缩减算子。"""

from dataclasses import replace
from typing import Any, Literal, Self, cast

from pydantic import Field, model_validator

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
    column_field,
)
from platform_server.apps.modeling.operators.estimators import (
    PrincipalComponents,
    projected,
)
from platform_server.apps.modeling.operators.featureblocks import (
    SelectRun,
    select_blocks,
)
from platform_server.apps.modeling.operators.fitting import (
    PLAN_TARGET,
    fit_columns,
    training_frame,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    ROLE_TARGET,
    Frame,
    FrameColumn,
    frame_input,
    matrix_of,
    numbers_of,
    without_columns,
)
from platform_server.apps.modeling.operators.pcablocks import (
    PcaRun,
    pca_blocks,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock

COMPONENT_PREFIX = "pc"  # 主成分输出列名前缀
_KEPT = "kept"  # 特征筛选拟合参数键
_COLUMNS = "columns"  # 主成分输入列名参数键
_MEAN = "mean"  # 主成分均值参数键
_COMPONENTS = "components"  # 主成分轴载荷参数键

type SelectMethod = Literal["variance", "correlation"]


class SelectFeatureConfig(OperatorConfig):
    """特征筛选算子配置。"""

    method: SelectMethod = Field(
        default="variance",
        title="特征筛选方法",
        description=(
            "variance=方差（不使用目标列）；"
            "correlation=与目标列的相关系数绝对值"
        ),
    )
    top_k: int = Field(
        default=5,
        ge=1,
        le=500,
        title="保留特征数",
        description="按评分从高到低保留指定数量的特征",
    )
    columns: list[str] = column_field(
        title="候选特征列",
        description="留空表示除目标列外的全部数值列",
        default_factory=list[str],
    )

    @model_validator(mode="after")
    def unique_columns(self) -> Self:
        """校验候选特征列不存在重复名称。"""
        if len(self.columns) != len(set(self.columns)):
            raise ValueError("候选特征列不能重复")
        return self


@register_operator
class SelectFeature(OperatorBase):
    """按方差或目标相关性保留前若干特征列。"""

    CODE = "select_feature"  # 算子编码
    NAME = "特征筛选"  # 算子显示名称
    DESCRIPTION = "按方差或与目标的相关性留下前若干列"  # 算子说明
    CATEGORY = "feature"  # 算子分类
    ICON = "list-checks"  # 算子图标名
    CONFIG_MODEL = SelectFeatureConfig  # 算子配置模型
    # 输入端口定义
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口定义
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    REQUIRES_FIT = True  # 需要拟合阶段

    def __init__(self, config: OperatorConfig) -> None:
        """初始化特征筛选算子状态。Args: config。"""
        super().__init__(config)
        self._kept: list[str] = []
        self._scores: dict[str, float] = {}
        self._train_rows = 0
        self._ran: SelectRun | None = None

    @property
    def _config(self) -> SelectFeatureConfig:
        """返回类型收窄后的特征筛选配置。"""
        if not isinstance(self.config, SelectFeatureConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
            raise OperatorError("特征筛选拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明输出列集依赖运行时数据无法静态确定。Args: config, inputs。"""
        del config, inputs
        return {"frame": None}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """拟合或复用保留列名并裁减输入特征列。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        fitting = not self._kept
        if fitting:
            self._fits(frame)
        candidates = self._candidates(frame)
        chosen = set(candidates)
        dropped = tuple(
            key for key in frame.keys if key in chosen and key not in self._kept
        )
        selected = without_columns(frame, dropped)
        if fitting:
            self._ran = self._recorded(selected, candidates, dropped)
        return {"frame": selected}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成特征筛选结果报告块。"""
        return () if self._ran is None else select_blocks(self._ran)

    def _recorded(
        self,
        selected: Frame,
        candidates: tuple[str, ...],
        dropped: tuple[str, ...],
    ) -> SelectRun:
        """构建本次筛选运行的报告上下文。

        Args: selected, candidates, dropped。
        """
        is_fallback = self._config.method == "correlation" and not _target_key(
            self.split_plan, selected
        )
        return SelectRun(
            result=selected,
            candidates=candidates,
            scores=dict(self._scores),
            kept=list(self._kept),
            removed=dropped,
            method="variance" if is_fallback else self._config.method,
            top_k=self._config.top_k,
            train_rows=self._train_rows,
            is_degraded=(
                self.split_plan is None
                and not selected.keys_by_role(ROLE_TARGET)
            ),
            is_fallback=is_fallback,
        )

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出保留的列名列表。"""
        return {_KEPT: list(self._kept)}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已拟合的保留列名列表。Args: params。"""
        self.validate_fitted(params)
        self._kept = [str(item) for item in cast("list[object]", params[_KEPT])]

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验保留列名列表非空且无重复项。Args: params。"""
        raw: object = params.get(_KEPT)
        if not isinstance(raw, list) or not raw:
            raise OperatorError("特征筛选没有留下任何一列")
        kept = [str(item) for item in cast("list[object]", raw)]
        if len(set(kept)) != len(kept):
            raise OperatorError("留下来的列有重复")

    def _candidates(self, frame: Frame) -> tuple[str, ...]:
        """返回参与特征筛选的候选列名。Args: frame。"""
        return fit_columns(frame, self._config.columns, self.split_plan)

    def _fits(self, frame: Frame) -> None:
        """在训练数据上计算各候选列得分并确定保留列表。Args: frame。"""
        config = self._config
        train = training_frame(frame, self.split_plan)
        candidates = self._candidates(frame)
        if not candidates:
            raise OperatorError("没有可筛的数值列")
        self._train_rows = train.row_count
        self._scores = {key: self._score(train, key) for key in candidates}
        ranked = sorted(
            candidates,
            key=lambda key: (-self._scores[key], key),
        )
        self._kept = ranked[: config.top_k]

    def _score(self, train: Frame, key: str) -> float:
        """按配置方法计算单个特征列得分。Args: train, key。"""
        if self._config.method == "correlation":
            target = _target_key(self.split_plan, train)
            if target:
                return abs(_correlation(train, key, target))
        return _variance(train, key)


class PcaConfig(OperatorConfig):
    """主成分降维算子配置。"""

    n_components: int = Field(
        default=2,
        ge=1,
        le=100,
        title="保留主成分数",
        description="指定降维后输出的主成分数量",
    )
    columns: list[str] = column_field(
        title="降维输入列",
        description="留空表示除目标列外的全部数值列",
        default_factory=list[str],
    )

    @model_validator(mode="after")
    def unique_columns(self) -> Self:
        """校验降维输入列不存在重复名称。"""
        if len(self.columns) != len(set(self.columns)):
            raise ValueError("降维输入列不能重复")
        return self


@register_operator
class Pca(OperatorBase):
    """将多个数值特征列投影为互不相关的主成分列。"""

    CODE = "pca"  # 算子编码
    NAME = "主成分降维"  # 算子显示名称
    DESCRIPTION = "将多个数值特征转换为互不相关的主成分"  # 算子说明
    CATEGORY = "feature"  # 算子分类
    ICON = "chart-mixed"  # 算子图标名
    CONFIG_MODEL = PcaConfig  # 算子配置模型
    # 输入端口定义
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口定义
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    REQUIRES_FIT = True  # 需要拟合阶段

    def __init__(self, config: OperatorConfig) -> None:
        """初始化主成分降维算子状态。Args: config。"""
        super().__init__(config)
        self._columns: list[str] = []
        self._mean: list[float] = []
        self._components: list[list[float]] = []
        self._explained: list[float] = []
        self._train_rows = 0
        self._ran: PcaRun | None = None

    @property
    def _config(self) -> PcaConfig:
        """返回类型收窄后的主成分配置。"""
        if not isinstance(self.config, PcaConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
            raise OperatorError("主成分降维拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明输出列集依赖运行时数据无法静态确定。Args: config, inputs。"""
        del config, inputs
        return {"frame": None}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """拟合或复用主成分轴并将输入特征列投影降维。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        fitting = not self._components
        if fitting:
            self._fits(frame)
        made = _with_components(frame, self._columns, self._axes())
        if fitting:
            self._ran = self._recorded(frame, made)
        return {"frame": made}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成主成分降维结果报告块。"""
        return () if self._ran is None else pca_blocks(self._ran)

    def _recorded(self, frame: Frame, made: Frame) -> PcaRun:
        """构建本次降维运行的报告上下文。Args: frame, made。"""
        return PcaRun(
            columns=tuple(self._columns),
            made=tuple(
                f"{COMPONENT_PREFIX}{seat + 1}"
                for seat in range(len(self._components))
            ),
            mean=list(self._mean),
            components=[list(row) for row in self._components],
            explained=list(self._explained),
            kept=len(made.columns),
            train_rows=self._train_rows,
            total_rows=frame.row_count,
        )

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出输入列名、中心点与主成分轴参数。"""
        return {
            _COLUMNS: list(self._columns),
            _MEAN: list(self._mean),
            _COMPONENTS: [list(row) for row in self._components],
        }

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已拟合的主成分参数。Args: params。"""
        self.validate_fitted(params)
        self._columns = [
            str(item) for item in cast("list[object]", params[_COLUMNS])
        ]
        self._mean = [
            float(str(item)) for item in cast("list[object]", params[_MEAN])
        ]
        self._components = [
            [float(str(value)) for value in cast("list[object]", row)]
            for row in cast("list[object]", params[_COMPONENTS])
        ]

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验主成分输入列、中心点与轴维度一致且无重复列。Args: params。"""
        columns = _as_list(params, _COLUMNS)
        mean = _as_list(params, _MEAN)
        axes = _as_list(params, _COMPONENTS)
        if not columns or not axes:
            raise OperatorError("主成分参数不完整")
        names = [str(item) for item in columns]
        if len(set(names)) != len(names):
            raise OperatorError("主成分的输入列有重复")
        if len(mean) != len(columns):
            raise OperatorError("主成分的中心点与列数对不上")
        for row in axes:
            if not isinstance(row, list) or len(
                cast("list[object]", row)
            ) != len(columns):
                raise OperatorError("主成分的轴与列数对不上")

    def _axes(self) -> tuple[list[float], list[list[float]]]:
        """返回中心点向量与主成分载荷矩阵。"""
        return self._mean, self._components

    def _fits(self, frame: Frame) -> None:
        """在训练数据上拟合主成分参数。Args: frame。"""
        config = self._config
        columns = fit_columns(frame, config.columns, self.split_plan)
        if not columns:
            raise OperatorError("没有可压的数值列")
        estimator = PrincipalComponents(n_components=config.n_components)
        train = training_frame(frame, self.split_plan)
        estimator.fit(matrix_of(train, columns))
        self._columns = list(columns)
        self._mean = estimator.mean
        self._components = estimator.components
        self._explained = estimator.explained
        self._train_rows = train.row_count


def _as_list(params: dict[str, Any], key: str) -> list[object]:
    """读取参数字典中的列表字段。Args: params, key。"""
    raw: object = params.get(key)
    return cast("list[object]", raw) if isinstance(raw, list) else []


def _variance(train: Frame, key: str) -> float:
    """计算指定数值列在训练集上的方差。Args: train, key。"""
    present = [value for value in numbers_of(train, key) if value is not None]
    if not present:
        return 0.0
    mean = sum(present) / len(present)
    return sum((value - mean) ** 2 for value in present) / len(present)


def _correlation(train: Frame, key: str, target: str) -> float:
    """计算指定特征列与目标列的相关系数。Args: train, key, target。"""
    pairs = [
        (left, right)
        for left, right in zip(
            numbers_of(train, key), numbers_of(train, target), strict=True
        )
        if left is not None and right is not None
    ]
    if len(pairs) < 2:  # noqa: PLR2004 —— 少于两个点谈不上相关性
        return 0.0
    lefts = [item[0] for item in pairs]
    rights = [item[1] for item in pairs]
    left_mean = sum(lefts) / len(lefts)
    right_mean = sum(rights) / len(rights)
    covariance = sum(
        (left - left_mean) * (right - right_mean)
        for left, right in zip(lefts, rights, strict=True)
    )
    spread = (
        sum((left - left_mean) ** 2 for left in lefts)
        * sum((right - right_mean) ** 2 for right in rights)
    ) ** 0.5
    return 0.0 if spread == 0.0 else covariance / spread


def _target_key(
    split_plan: dict[str, Any] | None, frame: Frame | None = None
) -> str:
    """解析相关性筛选使用的目标列名。Args: split_plan, frame。"""
    if split_plan is None:
        if frame is None:
            return ""
        targets = frame.keys_by_role(ROLE_TARGET)
        return targets[0] if len(targets) == 1 else ""
    target = split_plan.get(PLAN_TARGET)
    if not isinstance(target, str) or not target:
        raise OperatorError("相关性筛选需要目标列；无监督样本请改用方差筛选")
    return target


def _with_components(
    frame: Frame,
    columns: list[str],
    axes: tuple[list[float], list[list[float]]],
) -> Frame:
    """将指定输入列替换为主成分投影列。Args: frame, columns, axes。"""
    mean, components = axes
    rows = matrix_of(frame, tuple(columns))
    made = [projected(mean, components, row) for row in rows]
    kept = without_columns(frame, tuple(columns))
    made_columns = tuple(
        FrameColumn(
            key=f"{COMPONENT_PREFIX}{index + 1}",
            name=f"主成分 {index + 1}",
            dtype=DTYPE_NUMBER,
        )
        for index in range(len(components))
    )
    taken = set(kept.keys) & {column.key for column in made_columns}
    if taken:
        raise OperatorError(f"主成分列名已经有了：{'、'.join(sorted(taken))}")
    return replace(
        kept,
        columns=(*kept.columns, *made_columns),
        rows=tuple(
            (*row, *made[position]) for position, row in enumerate(kept.rows)
        ),
    )
