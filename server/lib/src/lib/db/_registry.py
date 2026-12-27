"""提供关系型、时序与向量数据库适配器的通用不可变注册表。"""

from __future__ import annotations

from collections.abc import Sequence
from types import MappingProxyType
from typing import Protocol

from sqlalchemy.engine import make_url


class _NamedAdapter(Protocol):
    """定义可登记数据库适配器的最小名称与后端标识协议。"""

    @property
    def name(self) -> str:
        """返回适配器唯一名称。"""
        ...

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回适配器匹配的连接串后端名称元组。"""
        ...


class AdapterRegistry[AdapterT: _NamedAdapter]:
    """管理不可变的数据库适配器按名称与后端标识索引映射。"""

    def __init__(
        self,
        adapters: Sequence[AdapterT],
        *,
        kind_label: str,
        error_type: type[ValueError],
    ) -> None:
        """按显式适配器序列构建只读适配器注册表。

        Args: adapters, kind_label, error_type。
        """
        by_name: dict[str, AdapterT] = {}
        by_backend: dict[str, AdapterT] = {}
        for adapter in adapters:
            if adapter.name in by_name:
                raise ValueError(f"重复注册的{kind_label}：{adapter.name}")
            by_name[adapter.name] = adapter
            for backend in adapter.backend_names:
                by_backend[backend] = adapter
        self._by_name = MappingProxyType(by_name)
        self._by_backend = MappingProxyType(by_backend)
        self._kind_label = kind_label
        self._error_type = error_type

    def get(self, name: str) -> AdapterT:
        """按名称获取已登记的适配器实例。

        Args: name。
        """
        adapter = self._by_name.get(name.strip().lower())
        if adapter is None:
            known = ", ".join(sorted(self._by_name))
            raise self._error_type(
                f"不支持的{self._kind_label}：{name}（已支持：{known}）"
            )
        return adapter

    def resolve(
        self, dsn: str, *, explicit: str | AdapterT | None = None
    ) -> AdapterT:
        """优先按显式适配器或名称、否则按连接串后端解析适配器。

        Args: dsn, explicit。
        """
        if explicit is not None and not isinstance(explicit, str):
            return explicit
        if isinstance(explicit, str):
            return self.get(explicit)
        backend = make_url(dsn).get_backend_name().lower()
        adapter = self._by_backend.get(backend)
        if adapter is None:
            known = ", ".join(sorted(self._by_backend))
            raise self._error_type(
                f"无法从连接串识别受支持的{self._kind_label}："
                f"{backend}（已支持：{known}）"
            )
        return adapter
