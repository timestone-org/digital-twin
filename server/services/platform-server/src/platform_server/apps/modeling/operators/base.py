"""定义建模算子基类、端口契约、参数字段辅助与对外描述结构。"""

import copy
from collections.abc import Mapping
from functools import cache
from typing import Any, ClassVar, Generic

from pydantic import BaseModel, ConfigDict, Field
from typing_extensions import TypeVar

from platform_server.apps.modeling.operators.observation_kinds import (
    observation_ports,
)
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.protocols import (
    SERVING_CHANNELS,
    ModelTask,
    ObservationKind,
)

__all__ = [
    "CATEGORIES",
    "CHANNEL_BINARY",
    "CHANNEL_JSON",
    "CONTRACTS",
    "CONTRACT_FRAME",
    "CONTRACT_METRICS",
    "CONTRACT_MODEL",
    "PREFETCHED_KEY",
    "SERVING_CHANNELS",
    "ColumnKeys",
    "ColumnsByPort",
    "OperatorBase",
    "OperatorConfig",
    "OperatorError",
    "OperatorSpec",
    "PortSpec",
    "cached_model_json_schema",
    "column_field",
    "moment_field",
    "table_field",
]

# 有序输出列键，None 表示静态无法推断
type ColumnKeys = tuple[str, ...] | None
type ColumnsByPort = Mapping[str, ColumnKeys]

CONTRACT_FRAME = "frame@v1"  # 表格帧数据契约
CONTRACT_MODEL = "model@v1"  # 训练模型描述契约
CONTRACT_METRICS = "metrics@v1"  # 评估指标数据契约

CONTRACTS: tuple[str, ...] = (  # 支持的全部端口数据契约
    CONTRACT_FRAME,
    CONTRACT_MODEL,
    CONTRACT_METRICS,
)

CATEGORIES: tuple[str, ...] = (  # 算子分类集合
    "source",
    "preprocess",
    "feature",
    "model",
    "postprocess",
    "evaluate",
)

CHANNEL_JSON = "json"  # 纯 JSON 参数发布通道
CHANNEL_BINARY = "binary"  # 二进制模型产物发布通道

PREFETCHED_KEY = "__prefetched__"  # 来源算子预取帧输入键


class OperatorError(Exception):
    """表示算子参数、输入列或数据不符合契约的业务错误。"""


class PortSpec(BaseModel):
    """描述算子输入或输出端口的契约与展示信息。"""

    model_config = ConfigDict(extra="forbid")

    name: str
    contract: str
    label: str = ""
    is_required: bool = True
    description: str = ""


class OperatorConfig(BaseModel):
    """所有算子参数模型的基类。"""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


# 算子配置泛型参数，默认回退至基类以兼容未特化子类
_ConfigT = TypeVar("_ConfigT", bound=OperatorConfig, default=OperatorConfig)


class OperatorSpec(BaseModel):
    """描述算子对外暴露的完整元数据与参数模式。"""

    model_config = ConfigDict(extra="forbid")

    code: str
    name: str
    description: str
    category: str
    spec_version: str
    icon: str
    inputs: list[PortSpec]
    outputs: list[PortSpec]
    config_schema: dict[str, Any]
    fit_required: bool
    serving_enabled: bool
    serving_window_required: bool
    serving_channel: str
    observation_kinds: dict[str, list[ObservationKind]] = Field(
        default_factory=dict[str, list[ObservationKind]]
    )


def column_field(
    *,
    title: str,
    description: str = "",
    default: Any = ...,
    default_factory: Any = None,
) -> Any:
    """声明用于选择输入帧列名的参数字段。

    Args: title, description, default, default_factory。
    """
    extra: dict[str, Any] = {"x-dt-widget": "column"}
    if default_factory is not None:
        return Field(
            default_factory=default_factory,
            title=title,
            description=description,
            json_schema_extra=extra,
        )
    return Field(
        default, title=title, description=description, json_schema_extra=extra
    )


def table_field(*, title: str, description: str = "") -> Any:
    """声明非空的台账引用参数字段。Args: title, description。"""
    return Field(
        ...,
        min_length=1,
        title=title,
        description=description,
        json_schema_extra={"x-dt-widget": "table"},
    )


def moment_field(*, default: Any, title: str, description: str = "") -> Any:
    """声明支持相对时间与绝对时刻的时间点参数字段。

    Args: default, title, description。
    """
    return Field(
        default,
        title=title,
        description=description,
        json_schema_extra={"x-dt-widget": "moment"},
    )


class OperatorBase(Generic[_ConfigT]):
    """所有建模算子的基类，定义训练、推理、报告与描述契约。"""

    CODE: ClassVar[str] = ""  # 全局唯一算子编码
    NAME: ClassVar[str] = ""  # 算子显示名称
    DESCRIPTION: ClassVar[str] = ""  # 算子功能简介
    CATEGORY: ClassVar[str] = ""  # 算子所属分类
    SPEC_VERSION: ClassVar[str] = "1.1"  # 算子契约版本号
    ICON: ClassVar[str] = "network"  # 算子面板图标名
    CONFIG_MODEL: ClassVar[type[OperatorConfig]] = OperatorConfig  # 参数模型类
    INPUTS: ClassVar[tuple[PortSpec, ...]] = ()  # 输入端口声明
    OUTPUTS: ClassVar[tuple[PortSpec, ...]] = ()  # 输出端口声明
    REQUIRES_FIT: ClassVar[bool] = False  # 是否需要训练拟合
    ENABLED_IN_SERVING: ClassVar[bool] = True  # 是否在推理阶段启用
    CHANGES_ROW_COUNT: ClassVar[bool] = False  # 是否会改变样本行数
    # 非推理期是否改写输出列集合
    CHANGES_COLUMNS_WITHOUT_SERVING: ClassVar[bool] = False
    SERVING_NEEDS_WINDOW: ClassVar[bool] = False  # 推理是否需要历史窗口
    SERVING_NEEDS_INDEX: ClassVar[bool] = False  # 推理是否需要行时刻索引
    FILLS_MISSING: ClassVar[bool] = False  # 是否填补缺失值
    PROVIDES_SPLIT_PLAN: ClassVar[bool] = False  # 是否提供数据切分计划
    SERVING_CHANNEL: ClassVar[str] = ""  # 模型发布通道，空串表示不产模型
    MODEL_TASK: ClassVar[ModelTask | None] = None  # 产模型算子的任务类型
    REQUIRES_MODEL_ARTIFACT: ClassVar[bool] = False  # 是否依赖外部模型产物
    RUNTIME_ATTRS: ClassVar[tuple[str, ...]] = (  # 运行期注入上下文属性名
        "tz_offset_minutes",
        "split_plan",
        "business_timezone",
    )

    tz_offset_minutes: int = 480  # 业务时区相对 UTC 的分钟偏移
    split_plan: dict[str, Any] | None = None  # 下游提供的样本切分计划
    business_timezone: str | None = None  # 业务时区名称

    def __init__(self, config: _ConfigT) -> None:
        """初始化算子实例并校验配置类型与算子声明一致。Args: config。"""
        if not isinstance(config, self.CONFIG_MODEL):
            raise OperatorError(
                f"算子「{self.NAME or self.CODE}」拿到了不匹配的参数"
            )
        self.config: _ConfigT = config

    def bind_runtime(
        self,
        *,
        tz_offset_minutes: int,
        split_plan: dict[str, Any] | None,
        business_timezone: str | None = None,
    ) -> None:
        """绑定运行期时区与切分计划上下文。

        Args: tz_offset_minutes, split_plan, business_timezone。
        """
        self.tz_offset_minutes = tz_offset_minutes
        self.split_plan = split_plan
        self.business_timezone = business_timezone

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """执行算子并返回各输出端口负载。Args: inputs。"""
        raise NotImplementedError

    def report(self) -> tuple[ReportBlock, ...]:
        """返回最近一次执行生成的结果报告块。"""
        return ()

    @classmethod
    def describe_columns(
        cls, config: _ConfigT, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """静态推断各帧输出端口的有序列名。Args: config, inputs。"""
        del config
        sources = [
            inputs.get(port.name)
            for port in cls.INPUTS
            if port.contract == CONTRACT_FRAME
        ]
        inherited = sources[0] if len(sources) == 1 else None
        return {
            port.name: inherited
            for port in cls.OUTPUTS
            if port.contract == CONTRACT_FRAME
        }

    def predict_rows(self, frame: Any) -> list[float]:
        """基于已拟合模型为输入样本帧逐行生成预测值。Args: frame。"""
        raise NotImplementedError

    def trained_estimator(self) -> object | None:
        """返回训练得到的估计器对象，不适用时返回 None。"""
        return None

    def attach_estimator(self, estimator: object) -> None:
        """挂载外部加载的估计器对象。Args: estimator。"""
        del estimator
        raise OperatorError(f"算子「{self.CODE}」不吃二进制产物")

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出可序列化的拟合参数，不适用时返回 None。"""
        return None

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载并应用已保存的拟合参数。Args: params。"""
        raise NotImplementedError

    @classmethod
    def accepts_empty_fit(cls, config: _ConfigT) -> bool:
        """判断当前配置下空拟合参数是否合法。Args: config。"""
        del config
        return False

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验拟合参数是否符合本算子契约。Args: params。"""

    @classmethod
    def spec(cls) -> OperatorSpec:
        """返回算子的完整对外描述规格。"""
        return OperatorSpec(
            code=cls.CODE,
            observation_kinds=observation_ports(
                cls.CODE,
                cls.CATEGORY,
                model_task=cls.MODEL_TASK,
                has_split_plan=cls.PROVIDES_SPLIT_PLAN,
            ),
            name=cls.NAME,
            description=cls.DESCRIPTION,
            category=cls.CATEGORY,
            spec_version=cls.SPEC_VERSION,
            icon=cls.ICON,
            inputs=list(cls.INPUTS),
            outputs=list(cls.OUTPUTS),
            config_schema=copy.deepcopy(
                _cached_config_schema(cls.CONFIG_MODEL)
            ),
            fit_required=cls.REQUIRES_FIT,
            serving_enabled=cls.ENABLED_IN_SERVING,
            serving_window_required=cls.SERVING_NEEDS_WINDOW,
            serving_channel=cls.SERVING_CHANNEL,
        )


@cache
def cached_model_json_schema(model: type[OperatorConfig]) -> dict[str, Any]:
    """返回参数模型的只读原始 JSON Schema。Args: model。"""
    return model.model_json_schema()


@cache
def _cached_config_schema(model: type[OperatorConfig]) -> dict[str, Any]:
    """导出参数模型的 JSON Schema 及有效默认值。Args: model。"""
    schema = copy.deepcopy(cached_model_json_schema(model))
    defaults = model.model_construct().model_dump(mode="json", by_alias=True)
    for key, value in defaults.items():
        field = schema.get("properties", {}).get(key)
        if isinstance(field, dict) and "default" not in field:
            field["default"] = value
    return schema
