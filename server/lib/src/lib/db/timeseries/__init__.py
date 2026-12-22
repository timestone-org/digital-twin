"""导出时序数据库引擎扩展协议、内置适配器、客户端与注册表入口。"""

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
from lib.db.timeseries.tdengine import TDENGINE_CAPABILITIES, TdengineAdapter
from lib.db.timeseries.tdengine_client import (
    AsyncTdengineClient,
    TdengineColumnParam,
    TdengineConnectionProtocol,
    TdengineDriverProtocol,
    TdengineError,
    TdengineErrorKind,
    TdengineFieldProtocol,
    TdengineResultProtocol,
    TdengineStmt2Batch,
    TdengineStmt2Protocol,
    TdengineTagParam,
    TdengineValueKind,
    classify_tdengine_error,
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
    quote_tdengine_str,
)
from lib.db.timeseries.timescaledb import (
    TIMESCALEDB_CAPABILITIES,
    TimescaleDbAdapter,
)

__all__ = [
    "BUILTIN_TIMESERIES_ADAPTERS",
    "DEFAULT_TIMESERIES_REGISTRY",
    "TDENGINE_CAPABILITIES",
    "TIMESCALEDB_CAPABILITIES",
    "AsyncTdengineClient",
    "TdengineAdapter",
    "TdengineColumnParam",
    "TdengineConnectionProtocol",
    "TdengineDriverProtocol",
    "TdengineError",
    "TdengineErrorKind",
    "TdengineFieldProtocol",
    "TdengineResultProtocol",
    "TdengineStmt2Batch",
    "TdengineStmt2Protocol",
    "TdengineTagParam",
    "TdengineValueKind",
    "TimeSeriesCapabilities",
    "TimeSeriesDialectAdapter",
    "TimeSeriesEndpoint",
    "TimeSeriesRegistry",
    "TimescaleDbAdapter",
    "UnsupportedTimeSeriesEngine",
    "classify_tdengine_error",
    "datetime_to_us",
    "get_timeseries_adapter",
    "parse_tdengine_timestamp",
    "quote_tdengine_ident",
    "quote_tdengine_str",
    "resolve_timeseries_adapter",
    "supported_timeseries_engines",
]
