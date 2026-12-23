"""提供 Milvus 向量数据库引擎适配器实现。"""

from __future__ import annotations

from typing import Any
from urllib.parse import quote, urlencode

from lib.db.dialects.protocol import PoolProfile
from lib.db.vector.protocol import VectorCapabilities, VectorEndpoint

MILVUS_CAPABILITIES = VectorCapabilities(  # Milvus 2.5 能力声明
    has_sql_interface=False,
    has_hnsw_index=True,
    has_ivfflat_index=True,
    has_cosine_distance=True,
    has_inner_product=True,
    has_l2_distance=True,
    has_metadata_filtering=True,
    max_dimensions=32768,
)

_HTTP_DRIVERS = frozenset(  # 明文 REST 传输驱动别名集合
    {"", "http", "rest", "milvus+http"}
)
_HTTPS_DRIVERS = frozenset(  # 加密 REST 传输驱动别名集合
    {"https", "tls", "milvus+https"}
)


def _format_host(host: str) -> str:
    """规范化连接串主机段并在需要时为 IPv6 地址补齐方括号。Args: host。"""
    if ":" in host and not host.startswith("["):
        return f"[{host}]"
    return host


class MilvusAdapter:
    """实现 Milvus REST 连接串与客户端连接池参数适配逻辑。"""

    @property
    def name(self) -> str:
        """返回 Milvus 引擎标识名称。"""
        return "milvus"

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回匹配的连接串后端名称集合。"""
        return ("milvus", "milvus+http", "milvus+https")

    @property
    def default_port(self) -> int:
        """返回 Milvus REST 与 gRPC 默认端口号。"""
        return 19530

    @property
    def capabilities(self) -> VectorCapabilities:
        """返回 Milvus 原生能力声明。"""
        return MILVUS_CAPABILITIES

    @property
    def has_sqlalchemy_engine(self) -> bool:
        """声明 Milvus 不通过 SQLAlchemy 异步引擎访问。"""
        return False

    def build_async_url(self, endpoint: VectorEndpoint) -> str:
        """构建带百分比转义凭据与可选查询参数的 Milvus 异步连接串。

        Args: endpoint。
        """
        raw_driver = (endpoint.driver or "").strip().lower()
        if raw_driver in _HTTP_DRIVERS:
            scheme = "milvus+http"
        elif raw_driver in _HTTPS_DRIVERS:
            scheme = "milvus+https"
        else:
            raise ValueError(f"不支持的 Milvus 驱动：{endpoint.driver}")
        user = quote(endpoint.user, safe="")
        password = quote(endpoint.password, safe="")
        credentials = (
            f"{user}:{password}@"
            if (endpoint.user or endpoint.password)
            else ""
        )
        database_path = (
            f"/{quote(endpoint.database, safe='')}" if endpoint.database else ""
        )
        query_part = (
            f"?{urlencode(endpoint.options)}" if endpoint.options else ""
        )
        host = _format_host(endpoint.host)
        return (
            f"{scheme}://{credentials}{host}:{endpoint.port}"
            f"{database_path}{query_part}"
        )

    def build_connect_args(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> dict[str, Any]:
        """构建 Milvus HTTP 传输层超时与连接上限参数。

        Args: profile, search_path。
        """
        del search_path
        return {
            "connect_timeout_s": profile.connect_timeout_s,
            "request_timeout_s": max(
                1.0, profile.statement_timeout_ms / 1000.0
            ),
            "max_connections": max(1, profile.pool_size + profile.max_overflow),
        }

    def session_init_statements(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> tuple[str, ...]:
        """返回建连后的会话初始化语句集合（REST 客户端无需额外语句）。

        Args: profile, search_path。
        """
        del profile, search_path
        return ()
