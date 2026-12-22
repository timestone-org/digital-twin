"""导出时序数据库引擎扩展协议、内置适配器与注册表入口。"""

from lib.db.timeseries.protocol import (
    TimeSeriesCapabilities,
    TimeSeriesDialectAdapter,
    TimeSeriesEndpoint,
)
from lib.db.timeseries.registry import (
    BUILTIN_TIMESERIES_ADAPTERS,
    DEFAULT_TIMESERIES_REGISTRY,
    TimeSeriesRegistry,
    UnsupportedTimeSeriesEngine,
    get_timeseries_adapter,
    resolve_timeseries_adapter,
    supported_timeseries_engines,
)
from lib.db.timeseries.timescaledb import (
    TIMESCALEDB_CAPABILITIES,
    TimescaleDbAdapter,
)

__all__ = [
    "BUILTIN_TIMESERIES_ADAPTERS",
    "DEFAULT_TIMESERIES_REGISTRY",
    "TIMESCALEDB_CAPABILITIES",
    "TimeSeriesCapabilities",
    "TimeSeriesDialectAdapter",
    "TimeSeriesEndpoint",
    "TimeSeriesRegistry",
    "TimescaleDbAdapter",
    "UnsupportedTimeSeriesEngine",
    "get_timeseries_adapter",
    "resolve_timeseries_adapter",
    "supported_timeseries_engines",
]
