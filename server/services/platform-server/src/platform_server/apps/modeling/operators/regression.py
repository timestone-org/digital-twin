"""提供线性回归与二分类逻辑回归两类系数型模型算子。"""

import math
from dataclasses import replace
from typing import Any, cast

from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    CONTRACT_MODEL,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.estimators import (
    BinaryLogit,
    LeastSquares,
    Regularization,
    logistic_probability,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    ROLE_FEATURE,
    Frame,
    FrameColumn,
    frame_input,
    matrix_of,
    numbers_of,
)
from platform_server.apps.modeling.operators.linearreport import (
    LogitTrained,
    Trained,
    linear_blocks,
    logit_blocks,
)
from platform_server.apps.modeling.operators.model import (
    SCORED_PRED,
    SCORED_PROBA,
    SCORED_TRUE,
    TASK_CLASSIFICATION,
    TASK_REGRESSION,
    scored_frame,
    single_target,
)
from platform_server.apps.modeling.operators.payloads import ModelPayload
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock

_DECISION_THRESHOLD = 0.5  # 正类判定概率默认阈值
LOGIT_PENALTY = "l2"  # 逻辑回归默认惩罚项
_TWO_CLASSES = 2  # 二分类模型类别数


class LinearRegressionConfig(OperatorConfig):
    """线性回归算子配置。"""

    use_intercept: bool = Field(
        default=True,
        title="拟合截距",
        description="关闭时截距固定为 0",
    )
    regularization: Regularization = Field(
        default="none",
        title="正则化",
        description=(
            "none=普通最小二乘；ridge=岭回归，按 alpha 收缩系数（截距不参与）"
        ),
    )
    ridge_alpha: float = Field(
        default=1.0,
        ge=0.0,
        title="岭回归正则化强度 α",
        description="仅适用于岭回归。数值越大，对回归系数的约束越强",
        json_schema_extra={"x-dt-visible-when": {"regularization": ["ridge"]}},
    )


@register_operator
class LinearRegressionOperator(OperatorBase):
    """拟合线性回归模型并对测试数据生成打分结果。"""

    CODE = "linear_regression"  # 算子编码
    MODEL_TASK = TASK_REGRESSION  # 模型任务类型
    NAME = "线性回归"  # 算子显示名称
    DESCRIPTION = "在训练集上拟合一条线性关系，并在测试集上打分"  # 算子说明
    CATEGORY = "model"  # 算子分类
    ICON = "chart-line"  # 算子图标名
    CONFIG_MODEL = LinearRegressionConfig  # 算子配置模型
    INPUTS = (  # 输入端口定义
        PortSpec(name="train", contract=CONTRACT_FRAME, label="训练集"),
        PortSpec(name="test", contract=CONTRACT_FRAME, label="测试集"),
    )
    OUTPUTS = (  # 输出端口定义
        PortSpec(name="model", contract=CONTRACT_MODEL, label="模型"),
        PortSpec(
            name="scored",
            contract=CONTRACT_FRAME,
            label="打分",
            description="测试集上的真实值与预测值，供评估算子算指标",
        ),
    )
    REQUIRES_FIT = True  # 需要拟合阶段
    SERVING_CHANNEL = "json"  # 可服务通道标识

    def __init__(self, config: OperatorConfig) -> None:
        """初始化线性回归算子状态。Args: config。"""
        super().__init__(config)
        self._coef: dict[str, float] = {}
        self._intercept = 0.0
        self._seen: Trained | None = None

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """在训练集上拟合并返回模型描述与测试集打分帧。Args: inputs。"""
        train = frame_input(inputs, "train")
        test = frame_input(inputs, "test")
        feature_keys = train.keys_by_role(ROLE_FEATURE)
        target_key = single_target(train)
        if not feature_keys:
            raise OperatorError("训练集里一个特征列都没有")
        config = _linear_config(self.config)
        self._fit(train, feature_keys, target_key)
        predicted = self.predict_rows(test)
        self._seen = self._trained(train, test, target_key, predicted)
        return {
            "model": ModelPayload(
                algo=self.CODE,
                task=TASK_REGRESSION,
                feature_keys=feature_keys,
                target_key=target_key,
                hyper_params=_hyper_params_of(config),
                fitted=self.dump_fitted() or {},
                serving_channel=self.SERVING_CHANNEL,
            ),
            "scored": scored_frame(
                test, target_key, predicted, train=train, task=TASK_REGRESSION
            ),
        }

    def report(self) -> tuple[ReportBlock, ...]:
        """生成线性回归拟合结果报告块。"""
        seen = self._seen
        return () if seen is None else linear_blocks(seen)

    def _trained(
        self,
        train: Frame,
        test: Frame,
        target_key: str,
        predicted: list[float],
    ) -> Trained:
        """构建线性回归报告上下文。Args: train, test, target_key, predicted。"""
        config = _linear_config(self.config)
        return Trained(
            train=train,
            test=test,
            keys=tuple(self._coef),
            target=target_key,
            predicted=predicted,
            coef=dict(self._coef),
            intercept=self._intercept,
            use_intercept=config.use_intercept,
            method=config.regularization,
        )

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明打分输出端口的固定列名。Args: config, inputs。"""
        del config, inputs
        return {"scored": (SCORED_TRUE, SCORED_PRED)}

    def predict_rows(self, frame: Frame) -> list[float]:
        """按已拟合参数计算每行回归预测值。Args: frame。"""
        if not self._coef:
            raise OperatorError("模型还没有拟合参数")
        keys = tuple(self._coef)
        rows = matrix_of(frame, keys)
        return [
            self._intercept
            + sum(
                self._coef[key] * value
                for key, value in zip(keys, row, strict=True)
            )
            for row in rows
        ]

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出各列回归系数与截距。"""
        return {"coef": dict(self._coef), "intercept": self._intercept}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已拟合的回归系数与截距。Args: params。"""
        self.validate_fitted(params)
        coef = cast("dict[str, object]", params["coef"])
        self._coef = {key: float(str(value)) for key, value in coef.items()}
        self._intercept = float(params["intercept"])

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验回归系数按列名建键且与截距均为有限数值。Args: params。"""
        raw: object = params.get("coef")
        if not isinstance(raw, dict) or not raw:
            raise OperatorError("模型缺少系数")
        coef = cast("dict[object, object]", raw)
        for key, value in coef.items():
            if not isinstance(key, str):
                raise OperatorError("系数必须按列 key 建键，不能按列下标")
            if not _is_finite(value):
                raise OperatorError(f"列「{key}」的系数不是有限数")
        if not _is_finite(params.get("intercept")):
            raise OperatorError("截距不是有限数")

    def _fit(
        self, train: Frame, feature_keys: tuple[str, ...], target_key: str
    ) -> None:
        """在训练集上拟合线性回归参数。

        Args: train, feature_keys, target_key。
        """
        target = numbers_of(train, target_key)
        if any(value is None for value in target):
            raise OperatorError("训练集的目标列里有空值，请先补上或去掉这些行")
        config = _linear_config(self.config)
        estimator = LeastSquares(
            use_intercept=config.use_intercept,
            regularization=config.regularization,
            ridge_alpha=config.ridge_alpha,
        )
        estimator.fit(
            matrix_of(train, feature_keys),
            [float(value or 0.0) for value in target],
        )
        self._coef = dict(zip(feature_keys, estimator.coef, strict=True))
        self._intercept = estimator.intercept


def _hyper_params_of(config: LinearRegressionConfig) -> dict[str, Any]:
    """提取线性回归的模型超参字典。Args: config。"""
    return {
        "use_intercept": config.use_intercept,
        "regularization": config.regularization,
        "ridge_alpha": config.ridge_alpha,
    }


def _is_finite(value: Any) -> bool:
    """判断值是否为有限数值且非布尔型。Args: value。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(float(value))


def _linear_config(config: OperatorConfig) -> LinearRegressionConfig:
    """将通用配置收窄为线性回归配置。Args: config。"""
    if not isinstance(config, LinearRegressionConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
        raise OperatorError("线性回归拿到了不匹配的参数")
    return config


class LogisticRegressionConfig(OperatorConfig):
    """逻辑回归算子配置。"""

    use_intercept: bool = Field(
        default=True,
        title="拟合截距",
        description="关闭时截距固定为 0",
    )
    regularization_strength: float = Field(
        default=1.0,
        gt=0.0,
        title="正则化强度的倒数",
        description="对应模型参数 C，取值必须大于 0",
    )
    positive_threshold: float = Field(
        default=_DECISION_THRESHOLD,
        ge=0.0,
        le=1.0,
        title="正类判定阈值",
        description=("预测概率大于或等于阈值时判为正类"),
    )


@register_operator
class LogisticRegressionOperator(OperatorBase):
    """拟合二分类逻辑回归模型并对测试数据生成打分结果。"""

    CODE = "logistic_regression"  # 算子编码
    MODEL_TASK = TASK_CLASSIFICATION  # 模型任务类型
    NAME = "逻辑回归"  # 算子显示名称
    DESCRIPTION = "在训练集上拟合一个两类判别模型，并在测试集上打分"  # 算子说明
    CATEGORY = "model"  # 算子分类
    ICON = "chart-pie"  # 算子图标名
    CONFIG_MODEL = LogisticRegressionConfig  # 算子配置模型
    INPUTS = (  # 输入端口定义
        PortSpec(name="train", contract=CONTRACT_FRAME, label="训练集"),
        PortSpec(name="test", contract=CONTRACT_FRAME, label="测试集"),
    )
    OUTPUTS = (  # 输出端口定义
        PortSpec(name="model", contract=CONTRACT_MODEL, label="模型"),
        PortSpec(
            name="scored",
            contract=CONTRACT_FRAME,
            label="打分",
            description="测试集上的真实类目与预测类目，供评估算子算指标",
        ),
    )
    REQUIRES_FIT = True  # 需要拟合阶段
    SERVING_CHANNEL = "json"  # 可服务通道标识

    def __init__(self, config: OperatorConfig) -> None:
        """初始化逻辑回归算子状态。Args: config。"""
        super().__init__(config)
        self._coef: dict[str, float] = {}
        self._intercept = 0.0
        self._classes: list[float] = []
        self._rounds: tuple[int | None, int] = (None, 0)
        self._seen: LogitTrained | None = None

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明打分输出端口的固定列名。Args: config, inputs。"""
        del config, inputs
        return {"scored": (SCORED_TRUE, SCORED_PRED, SCORED_PROBA)}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """在训练集上拟合并返回模型描述与测试集打分帧。Args: inputs。"""
        train = frame_input(inputs, "train")
        test = frame_input(inputs, "test")
        feature_keys = train.keys_by_role(ROLE_FEATURE)
        target_key = single_target(train)
        if not feature_keys:
            raise OperatorError("训练集里一个特征列都没有")
        self._fit(train, feature_keys, target_key)
        probabilities = self.predict_proba(test)
        predicted = self._labels_of(probabilities)
        self._seen = self._trained(train, test, target_key, predicted)
        return {
            "model": ModelPayload(
                algo=self.CODE,
                task=TASK_CLASSIFICATION,
                feature_keys=feature_keys,
                target_key=target_key,
                hyper_params=_logit_hyper_params(_logit_config(self.config)),
                fitted=self.dump_fitted() or {},
                serving_channel=self.SERVING_CHANNEL,
            ),
            "scored": _with_proba(
                scored_frame(
                    test,
                    target_key,
                    predicted,
                    train=train,
                    task=TASK_CLASSIFICATION,
                ),
                probabilities,
                self._classes,
            ),
        }

    def report(self) -> tuple[ReportBlock, ...]:
        """生成逻辑回归拟合结果报告块。"""
        seen = self._seen
        return () if seen is None else logit_blocks(seen)

    def predict_rows(self, frame: Frame) -> list[float]:
        """按已拟合参数与判定阈值输出每行预测类别。Args: frame。"""
        return self._labels_of(self.predict_proba(frame))

    def predict_proba(self, frame: Frame) -> list[float]:
        """计算每行样本属于正类的概率。Args: frame。"""
        if not self._coef:
            raise OperatorError("模型还没有拟合参数")
        keys = tuple(self._coef)
        coef = [self._coef[key] for key in keys]
        return [
            logistic_probability(coef, self._intercept, row)
            for row in matrix_of(frame, keys)
        ]

    def _labels_of(self, probabilities: list[float]) -> list[float]:
        """按配置阈值将概率转换为类别标签。Args: probabilities。"""
        threshold = _logit_config(self.config).positive_threshold
        return [
            self._classes[1 if value >= threshold else 0]
            for value in probabilities
        ]

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出各列系数、截距与类别列表。"""
        return {
            "coef": dict(self._coef),
            "intercept": self._intercept,
            "classes": list(self._classes),
        }

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载已拟合的系数、截距与类别列表。Args: params。"""
        self.validate_fitted(params)
        coef = cast("dict[str, object]", params["coef"])
        self._coef = {key: float(str(value)) for key, value in coef.items()}
        self._intercept = float(params["intercept"])
        self._classes = [
            float(str(item)) for item in cast("list[object]", params["classes"])
        ]

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验系数、截距均为有限数值且包含两个类别。Args: params。"""
        raw: object = params.get("coef")
        if not isinstance(raw, dict) or not raw:
            raise OperatorError("模型缺少系数")
        coef = cast("dict[object, object]", raw)
        for key, value in coef.items():
            if not isinstance(key, str):
                raise OperatorError("系数必须按列 key 建键，不能按列下标")
            if not _is_finite(value):
                raise OperatorError(f"列「{key}」的系数不是有限数")
        if not _is_finite(params.get("intercept")):
            raise OperatorError("模型的截距不是有限数")
        classes: object = params.get("classes")
        if not isinstance(classes, list):
            raise OperatorError("两类模型必须恰好带两个类目")
        if len(cast("list[object]", classes)) != _TWO_CLASSES:
            raise OperatorError("两类模型必须恰好带两个类目")

    def _fit(
        self, train: Frame, feature_keys: tuple[str, ...], target_key: str
    ) -> None:
        """在训练集上拟合逻辑回归参数。

        Args: train, feature_keys, target_key。
        """
        config = _logit_config(self.config)
        target = numbers_of(train, target_key)
        if any(value is None for value in target):
            raise OperatorError("训练集的目标列里有空值，请先补一个填缺失")
        estimator = BinaryLogit(
            use_intercept=config.use_intercept,
            regularization_strength=config.regularization_strength,
        )
        estimator.fit(
            matrix_of(train, feature_keys),
            [float(value or 0.0) for value in target],
        )
        self._coef = dict(zip(feature_keys, estimator.coef, strict=True))
        self._intercept = estimator.intercept
        self._classes = estimator.classes
        self._rounds = (estimator.n_iter, estimator.max_iter)

    def _trained(
        self,
        train: Frame,
        test: Frame,
        target_key: str,
        predicted: list[float],
    ) -> LogitTrained:
        """构建逻辑回归报告上下文。Args: train, test, target_key, predicted。"""
        config = _logit_config(self.config)
        return LogitTrained(
            fit=Trained(
                train=train,
                test=test,
                keys=tuple(self._coef),
                target=target_key,
                predicted=predicted,
                coef=dict(self._coef),
                intercept=self._intercept,
                use_intercept=config.use_intercept,
                method=LOGIT_PENALTY,
            ),
            classes=list(self._classes),
            n_iter=self._rounds[0],
            max_iter=self._rounds[1],
            threshold=config.positive_threshold,
        )


def _logit_config(config: OperatorConfig) -> LogisticRegressionConfig:
    """将通用配置收窄为逻辑回归配置。Args: config。"""
    if not isinstance(config, LogisticRegressionConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
        raise OperatorError("逻辑回归拿到了不匹配的参数")
    return config


def _logit_hyper_params(config: LogisticRegressionConfig) -> dict[str, Any]:
    """提取逻辑回归的模型超参字典。Args: config。"""
    return {
        "use_intercept": config.use_intercept,
        "regularization_strength": config.regularization_strength,
        "positive_threshold": config.positive_threshold,
    }


def _with_proba(
    scored: Frame, probabilities: list[float], classes: list[float]
) -> Frame:
    """在打分帧末尾追加正类概率列。Args: scored, probabilities, classes。"""
    column = FrameColumn(
        key=SCORED_PROBA,
        name="正类概率",
        dtype=DTYPE_NUMBER,
        probability_classes=tuple(classes),
    )
    rows = tuple(
        (*row, value)
        for row, value in zip(scored.rows, probabilities, strict=True)
    )
    return replace(scored, columns=(*scored.columns, column), rows=rows)
