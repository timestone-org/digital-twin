"""提供时序数据库引擎适配器的显式只读注册表与查询入口。"""

from __future__ import annotations

from lib.db._registry import AdapterRegistry
from lib.db.timeseries.protocol import TimeSeriesDialectAdapter
from lib.db.timeseries.tdengine import TdengineAdapter
from lib.db.timeseries.timescaledb import TimescaleDbAdapter


class UnsupportedTimeSeriesEngine(ValueError):
    """表示请求的时序数据库引擎未在注册表中登记。"""


# 内置时序引擎适配器元组
_BUILTIN_TIMESERIES_ADAPTERS: tuple[TimeSeriesDialectAdapter, ...] = (
    TimescaleDbAdapter(),
    TdengineAdapter(),
)
# 全局默认时序引擎注册表
_DEFAULT_TIMESERIES_REGISTRY: AdapterRegistry[TimeSeriesDialectAdapter] = (
    AdapterRegistry(
        _BUILTIN_TIMESERIES_ADAPTERS,
        kind_label="时序数据库引擎",
        error_type=UnsupportedTimeSeriesEngine,
    )
)


def get_timeseries_adapter(name: str) -> TimeSeriesDialectAdapter:
    """从默认注册表按名称获取时序数据库引擎适配器。

    Args: name。
    """
    return _DEFAULT_TIMESERIES_REGISTRY.get(name)
