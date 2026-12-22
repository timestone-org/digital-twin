"""提供时序数据库引擎适配器的显式只读注册表与解析入口。"""

from __future__ import annotations

from collections.abc import Sequence
from types import MappingProxyType

from sqlalchemy.engine import make_url

from lib.db.timeseries.protocol import TimeSeriesDialectAdapter
from lib.db.timeseries.tdengine import TdengineAdapter
from lib.db.timeseries.timescaledb import TimescaleDbAdapter

BUILTIN_TIMESERIES_ADAPTERS: tuple[TimeSeriesDialectAdapter, ...] = (
    TimescaleDbAdapter(),
    TdengineAdapter(),
)  # 内置时序引擎适配器元组


class UnsupportedTimeSeriesEngine(ValueError):
    """表示请求的时序数据库引擎未在注册表中登记。"""


class TimeSeriesRegistry:
    """管理不可变的时序数据库引擎适配器映射与解析。"""

    def __init__(
        self,
        adapters: Sequence[
            TimeSeriesDialectAdapter
        ] = BUILTIN_TIMESERIES_ADAPTERS,
    ) -> None:
        """按显式适配器序列构建时序引擎注册表。

        Args: adapters。
        """
        by_name: dict[str, TimeSeriesDialectAdapter] = {}
        by_backend: dict[str, TimeSeriesDialectAdapter] = {}
        for adapter in adapters:
            if adapter.name in by_name:
                raise ValueError(f"重复注册的时序数据库引擎：{adapter.name}")
            by_name[adapter.name] = adapter
            for backend in adapter.backend_names:
                by_backend[backend] = adapter
        self._by_name = MappingProxyType(by_name)
        self._by_backend = MappingProxyType(by_backend)

    def names(self) -> tuple[str, ...]:
        """返回已注册时序引擎的有序名称元组。"""
        return tuple(self._by_name.keys())

    def get(self, name: str) -> TimeSeriesDialectAdapter:
        """按引擎名称获取对应适配器实例。

        Args: name。
        """
        adapter = self._by_name.get(name.strip().lower())
        if adapter is None:
            known = ", ".join(sorted(self._by_name))
            raise UnsupportedTimeSeriesEngine(
                f"不支持的时序数据库引擎：{name}（已支持：{known}）"
            )
        return adapter

    def resolve(
        self,
        dsn: str,
        *,
        engine: str | TimeSeriesDialectAdapter | None = None,
    ) -> TimeSeriesDialectAdapter:
        """优先按显式引擎、否则按连接串后端解析适配器。

        Args: dsn, engine。
        """
        if isinstance(engine, TimeSeriesDialectAdapter):
            return engine
        if isinstance(engine, str):
            return self.get(engine)
        backend = make_url(dsn).get_backend_name().lower()
        adapter = self._by_backend.get(backend)
        if adapter is None:
            known = ", ".join(sorted(self._by_backend))
            raise UnsupportedTimeSeriesEngine(
                f"无法从连接串识别受支持的时序引擎：{backend}（已支持：{known}）"
            )
        return adapter

    def with_adapters(
        self, *extra: TimeSeriesDialectAdapter
    ) -> TimeSeriesRegistry:
        """返回追加扩展引擎后的新不可变注册表实例。

        Args: extra。
        """
        return TimeSeriesRegistry((*self._by_name.values(), *extra))


DEFAULT_TIMESERIES_REGISTRY = TimeSeriesRegistry()  # 全局默认时序引擎注册表


def get_timeseries_adapter(name: str) -> TimeSeriesDialectAdapter:
    """从默认注册表按名称获取时序数据库引擎适配器。

    Args: name。
    """
    return DEFAULT_TIMESERIES_REGISTRY.get(name)


def resolve_timeseries_adapter(
    dsn: str, *, engine: str | TimeSeriesDialectAdapter | None = None
) -> TimeSeriesDialectAdapter:
    """从默认注册表按连接串或显式引擎名解析时序适配器。

    Args: dsn, engine。
    """
    return DEFAULT_TIMESERIES_REGISTRY.resolve(dsn, engine=engine)


def supported_timeseries_engines() -> tuple[str, ...]:
    """返回默认注册表中已启用的全部时序引擎名称。"""
    return DEFAULT_TIMESERIES_REGISTRY.names()
