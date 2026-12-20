"""提供随机森林与梯度提升树回归算子。"""

from typing import Any, Literal, cast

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
from platform_server.apps.modeling.operators.estimators import TreeEnsemble
from platform_server.apps.modeling.operators.frame import (
    ROLE_FEATURE,
    Frame,
    frame_input,
    matrix_of,
    numbers_of,
)
from platform_server.apps.modeling.operators.model import (
    SCORED_PRED,
    SCORED_TRUE,
    TASK_REGRESSION,
    scored_frame,
    single_target,
)
from platform_server.apps.modeling.operators.payloads import ModelPayload
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.operators.treereport import (
    TreeTrained,
    tree_blocks,
)

MAX_TREES = 500  # 决策树数量上限
MAX_DEPTH = 40  # 单棵树最大深度上限

type TreeShape = Literal["forest", "gbdt"]


class TreeRegressorConfig(OperatorConfig):
    """树回归的配置参数。"""

    shape: TreeShape = Field(
        default="forest",
        title="树模型类型",
        description=("forest=随机森林；" "gbdt=梯度提升树"),
    )
    n_estimators: int = Field(
        default=100,
        ge=1,
        le=MAX_TREES,
        title="决策树数量",
        description="增加树的数量通常会延长训练时间并增大模型体积",
    )
    max_depth: int = Field(
        default=0,
        ge=0,
        le=MAX_DEPTH,
        title="单棵树最大深度",
        description="设为 0 时，随机森林不限制深度，梯度提升树使用算法默认值",
    )
    random_state: int = Field(
        default=42,
        ge=0,
        le=2**32 - 1,
        title="随机种子",
        description="固定种子便于复现实验结果",
    )


@register_operator
class TreeRegressor(OperatorBase):
    """执行随机森林或梯度提升回归训练与预测。"""

    CODE = "tree_regressor"  # 算子标识
    MODEL_TASK = TASK_REGRESSION  # 建模任务类型
    NAME = "树回归"  # 算子名称
    DESCRIPTION = "随机森林 / 梯度提升回归；对量纲不敏感，但不会外推"  # 说明
    CATEGORY = "model"  # 算子分类
    ICON = "network"  # 算子图标
    CONFIG_MODEL = TreeRegressorConfig  # 配置模型
    INPUTS = (  # 输入端口
        PortSpec(name="train", contract=CONTRACT_FRAME, label="训练集"),
        PortSpec(name="test", contract=CONTRACT_FRAME, label="测试集"),
    )
    OUTPUTS = (  # 输出端口
        PortSpec(name="model", contract=CONTRACT_MODEL, label="模型"),
        PortSpec(
            name="scored",
            contract=CONTRACT_FRAME,
            label="打分",
            description="测试集上的真实值与预测值，供评估算子算指标",
        ),
    )
    REQUIRES_FIT = True  # 需要训练拟合
    SERVING_CHANNEL = "binary"  # 服务产物通道

    def __init__(self, config: OperatorConfig) -> None:
        """初始化树回归算子。Args: config。"""
        super().__init__(config)
        self._trees: TreeEnsemble | None = None
        self._feature_keys: tuple[str, ...] = ()
        self._seen: TreeTrained | None = None

    @property
    def _config(self) -> TreeRegressorConfig:
        """返回校验后的树回归配置。"""
        if not isinstance(self.config, TreeRegressorConfig):  # pragma: no cover  # 注册表保证参数类型  # noqa: E501  # fmt: skip
            raise OperatorError("树回归拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明打分输出端口的固定列集。Args: config, inputs。"""
        del config, inputs
        return {"scored": (SCORED_TRUE, SCORED_PRED)}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """在训练集上拟合模型并对测试集打分。Args: inputs。"""
        train = frame_input(inputs, "train")
        test = frame_input(inputs, "test")
        feature_keys = train.keys_by_role(ROLE_FEATURE)
        target_key = single_target(train)
        if not feature_keys:
            raise OperatorError("训练集里一个特征列都没有")
        self._fit(train, feature_keys, target_key)
        predicted = self.predict_rows(test)
        self._seen = self._trained(train, test, target_key, predicted)
        return {
            "model": ModelPayload(
                algo=self.CODE,
                task=TASK_REGRESSION,
                feature_keys=feature_keys,
                target_key=target_key,
                hyper_params=_hyper_params_of(self._config),
                fitted={},
                serving_channel=self.SERVING_CHANNEL,
            ),
            "scored": scored_frame(
                test, target_key, predicted, train=train, task=TASK_REGRESSION
            ),
        }

    def report(self) -> tuple[ReportBlock, ...]:
        """返回树回归步骤的结果报告块。"""
        seen = self._seen
        return () if seen is None else tree_blocks(seen)

    def _trained(
        self,
        train: Frame,
        test: Frame,
        target_key: str,
        predicted: list[float],
    ) -> TreeTrained:
        """构建本次拟合的执行摘要。Args: train, test, target_key, predicted。"""
        config = self._config
        trees = self._trees
        if trees is None:  # pragma: no cover  # 仅在 _fit 成功后调用
            raise OperatorError("模型还没有拟合结果")
        return TreeTrained(
            trees=trees,
            train=train,
            test=test,
            keys=self._feature_keys,
            target=target_key,
            predicted=predicted,
            kind=config.shape,
            depth_configured=config.max_depth,
        )

    def predict_rows(self, frame: Frame) -> list[float]:
        """对输入数据帧执行批量预测。Args: frame。"""
        trees = self._trees
        if trees is None:
            raise OperatorError("模型还没有拟合结果")
        return trees.predict(matrix_of(frame, self._feature_keys))

    def trained_estimator(self) -> object | None:
        """返回已训练的模型对象。"""
        return None if self._trees is None else self._trees.estimator

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出推理所需的特征列序。"""
        return {"feature_keys": list(self._feature_keys)}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载并恢复特征列序。Args: params。"""
        self.validate_fitted(params)
        raw = cast("list[object]", params["feature_keys"])
        self._feature_keys = tuple(str(item) for item in raw)

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验拟合参数中的特征列序。Args: params。"""
        raw: object = params.get("feature_keys")
        if not isinstance(raw, list) or not raw:
            raise OperatorError("树模型缺少特征列序")
        keys = [str(item) for item in cast("list[object]", raw)]
        if len(set(keys)) != len(keys):
            raise OperatorError("特征列序里有重复")

    def attach_estimator(self, estimator: object) -> None:
        """挂载已加载的树模型对象。Args: estimator。"""
        trees = TreeEnsemble(
            kind=self._config.shape,
            n_estimators=self._config.n_estimators,
            max_depth=self._config.max_depth or None,
            random_state=self._config.random_state,
        )
        trees.adopt(estimator, feature_count=len(self._feature_keys))
        self._trees = trees

    def _fit(
        self, train: Frame, feature_keys: tuple[str, ...], target_key: str
    ) -> None:
        """使用训练集拟合树回归模型。Args: train, feature_keys, target_key。"""
        config = self._config
        target = numbers_of(train, target_key)
        if any(value is None for value in target):
            raise OperatorError("训练集的目标列里有空值，请先补一个填缺失")
        trees = TreeEnsemble(
            kind=config.shape,
            n_estimators=config.n_estimators,
            max_depth=config.max_depth or None,
            random_state=config.random_state,
        )
        trees.fit(
            matrix_of(train, feature_keys),
            [float(value or 0.0) for value in target],
        )
        self._trees = trees
        self._feature_keys = feature_keys


def _hyper_params_of(config: TreeRegressorConfig) -> dict[str, Any]:
    """提取需记录的模型超参数。Args: config。"""
    return {
        "shape": config.shape,
        "n_estimators": config.n_estimators,
        "max_depth": config.max_depth,
        "random_state": config.random_state,
    }
