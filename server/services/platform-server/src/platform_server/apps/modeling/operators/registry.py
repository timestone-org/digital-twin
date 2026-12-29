"""提供算子类的进程内单例注册、检索、校验与实例化能力。"""

import inspect
from collections.abc import Mapping
from types import MappingProxyType
from typing import Any

from platform_server.apps.modeling.operators.base import (
    CATEGORIES,
    CONTRACT_MODEL,
    CONTRACTS,
    PREFETCHED_KEY,
    SERVING_CHANNELS,
    OperatorBase,
    OperatorConfig,
    OperatorSpec,
    PortSpec,
)
from platform_server.apps.modeling.schemas.operator import (
    CanvasOperatorOut,
    OperatorOut,
)


class OperatorRegistryError(Exception):
    """算子注册元数据不合法异常。"""


class OperatorRegistry:
    """按算子编码维护与校验算子类注册表。"""

    def __init__(self) -> None:
        """初始化空的算子注册表。"""
        self._classes: dict[str, type[OperatorBase[Any]]] = {}
        self._canvas_catalog: tuple[CanvasOperatorOut, ...] | None = None
        self._operator_catalog: Mapping[str, OperatorOut] | None = None

    def register[OperatorT: OperatorBase[Any]](
        self, operator: type[OperatorT]
    ) -> type[OperatorT]:
        """校验并登记算子类。Args: operator。"""
        _check(operator)
        if operator.CODE in self._classes:
            raise OperatorRegistryError(f"算子码重复：{operator.CODE}")
        self._classes[operator.CODE] = operator
        self._canvas_catalog = None
        self._operator_catalog = None
        return operator

    def get(self, code: str) -> type[OperatorBase[Any]]:
        """按编码获取已登记的算子类。Args: code。"""
        operator = self._classes.get(code)
        if operator is None:
            raise OperatorRegistryError(f"未知算子「{code}」")
        return operator

    def has(self, code: str) -> bool:
        """判断是否已登记指定编码的算子。Args: code。"""
        return code in self._classes

    def codes(self) -> tuple[str, ...]:
        """返回排序后的全部算子编码。"""
        return tuple(sorted(self._classes))

    def specs(self) -> list[OperatorSpec]:
        """返回按分类与编码排序的全部算子描述。"""
        order = {name: index for index, name in enumerate(CATEGORIES)}
        classes = sorted(
            self._classes.values(),
            key=lambda item: (order[item.CATEGORY], item.CODE),
        )
        return [item.spec() for item in classes]

    def canvas_catalog(self) -> tuple[CanvasOperatorOut, ...]:
        """返回按分类与编码排序的只读画布算子目录。"""
        if self._canvas_catalog is None:
            self._canvas_catalog = tuple(
                CanvasOperatorOut.model_validate(spec) for spec in self.specs()
            )
        return self._canvas_catalog

    def operator_catalog(self) -> Mapping[str, OperatorOut]:
        """返回按算子编码索引的只读算子对外描述映射。"""
        if self._operator_catalog is None:
            self._operator_catalog = MappingProxyType(
                {
                    spec.code: OperatorOut.model_validate(spec)
                    for spec in self.specs()
                }
            )
        return self._operator_catalog

    def operator_out(self, code: str) -> OperatorOut:
        """按编码获取只读算子对外描述。Args: code。"""
        operator = self.operator_catalog().get(code)
        if operator is None:
            raise OperatorRegistryError(f"未知算子「{code}」")
        return operator

    def build(
        self, code: str, config: dict[str, object]
    ) -> tuple[OperatorBase[Any], OperatorConfig]:
        """按编码和配置字典实例化算子及校验后配置。Args: code, config。"""
        operator = self.get(code)
        parsed = operator.CONFIG_MODEL.model_validate(config)
        return operator(parsed), parsed


registry = OperatorRegistry()


def register_operator[OperatorT: OperatorBase[Any]](
    operator: type[OperatorT],
) -> type[OperatorT]:
    """将算子类登记到全局单例注册表。Args: operator。"""
    return registry.register(operator)


def _check(operator: type[OperatorBase[Any]]) -> None:
    """校验算子类的元数据与契约声明。Args: operator。"""
    if not operator.CODE or not operator.NAME or not operator.ICON:
        raise OperatorRegistryError(f"{operator.__name__} 缺 CODE/NAME/ICON")
    if operator.CATEGORY not in CATEGORIES:
        raise OperatorRegistryError(
            f"{operator.CODE} 的分类「{operator.CATEGORY}」不在名单里"
        )
    _check_ports(operator.CODE, operator.INPUTS, "输入")
    _check_ports(operator.CODE, operator.OUTPUTS, "输出")
    _check_serving_channel(operator)
    _check_runtime_attrs(operator)


def _check_ports(code: str, ports: tuple[PortSpec, ...], side: str) -> None:
    """校验算子端口名唯一性及契约有效性。Args: code, ports, side。"""
    names = [port.name for port in ports]
    if len(names) != len(set(names)):
        raise OperatorRegistryError(f"{code} 的{side}端口名重复")
    if PREFETCHED_KEY in names:
        raise OperatorRegistryError(
            f"{code} 的{side}端口占用了引擎的保留键 {PREFETCHED_KEY}"
        )
    for port in ports:
        if port.contract not in CONTRACTS:
            raise OperatorRegistryError(
                f"{code} 的端口「{port.name}」用了未知契约 {port.contract}"
            )


def _check_serving_channel(operator: type[OperatorBase[Any]]) -> None:
    """校验模型产出与可服务通道声明一致性。Args: operator。"""
    produces_model = any(
        port.contract == CONTRACT_MODEL for port in operator.OUTPUTS
    )
    channel = operator.SERVING_CHANNEL
    if produces_model and channel not in SERVING_CHANNELS:
        raise OperatorRegistryError(
            f"{operator.CODE} 产出模型却没声明可服务通道"
        )
    if not produces_model and channel:
        raise OperatorRegistryError(
            f"{operator.CODE} 不产出模型，不该声明可服务通道"
        )


def _check_runtime_attrs(operator: type[OperatorBase[Any]]) -> None:
    """校验运行时注入属性声明与绑定方法参数一致。Args: operator。"""
    parameters = inspect.signature(operator.bind_runtime).parameters
    declared = set(operator.RUNTIME_ATTRS)
    accepted = {name for name in parameters if name != "self"}
    if declared != accepted:
        raise OperatorRegistryError(
            f"{operator.CODE} 的 RUNTIME_ATTRS 与 bind_runtime 形参对不上："
            f"{sorted(declared)} vs {sorted(accepted)}"
        )
    missing = declared - set(vars(OperatorBase))
    if missing:
        raise OperatorRegistryError(
            f"{operator.CODE} 的 RUNTIME_ATTRS 里 {sorted(missing)} 没有默认值"
        )
