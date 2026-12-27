"""提供 TDengine 时序数据库引擎适配器实现。"""

from __future__ import annotations

from urllib.parse import quote, urlencode

from lib.db.timeseries.protocol import (
    TimeSeriesCapabilities,
    TimeSeriesEndpoint,
)

TDENGINE_CAPABILITIES = TimeSeriesCapabilities(  # TDengine 引擎能力声明
    max_batch_rows=5_000,
)

_DEFAULT_DRIVER = "taosws"  # 默认 WebSocket 异步驱动名称


class TdengineAdapter:
    """实现 TDengine WebSocket 连接串适配逻辑。"""

    @property
    def name(self) -> str:
        """返回 TDengine 引擎标识名称。"""
        return "tdengine"

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回匹配的连接串后端名称集合。"""
        return ("taosws", "tdengine")

    @property
    def default_port(self) -> int:
        """返回 TDengine WebSocket 默认端口号。"""
        return 6041

    @property
    def capabilities(self) -> TimeSeriesCapabilities:
        """返回 TDengine 原生能力声明。"""
        return TDENGINE_CAPABILITIES

    @property
    def has_sqlalchemy_engine(self) -> bool:
        """声明 TDengine 不通过 SQLAlchemy 异步引擎访问。"""
        return False

    def build_async_url(self, endpoint: TimeSeriesEndpoint) -> str:
        """构建带百分比转义凭据与可选查询参数的 TDengine WebSocket 连接串。

        Args: endpoint。
        """
        if (
            endpoint.driver
            and endpoint.driver.strip().lower() != _DEFAULT_DRIVER
        ):
            raise ValueError(f"不支持的 TDengine 驱动：{endpoint.driver}")
        user = quote(endpoint.user, safe="")
        password = quote(endpoint.password, safe="")
        database_path = (
            f"/{quote(endpoint.database, safe='')}" if endpoint.database else ""
        )
        query_part = (
            f"?{urlencode(endpoint.options)}" if endpoint.options else ""
        )
        return (
            f"taosws://{user}:{password}"
            f"@{endpoint.host}:{endpoint.port}{database_path}{query_part}"
        )
