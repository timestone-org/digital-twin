"""提供 pgvector 向量数据库引擎适配器实现。"""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from lib.db.dialects.protocol import PoolProfile
from lib.db.vector.protocol import VectorCapabilities, VectorEndpoint

PGVECTOR_CAPABILITIES = VectorCapabilities(  # pgvector 能力声明
    has_sql_interface=True,
    has_hnsw_index=True,
    has_ivfflat_index=True,
    has_cosine_distance=True,
    has_inner_product=True,
    has_l2_distance=True,
    has_metadata_filtering=True,
    max_dimensions=2000,
)

_DEFAULT_DRIVER = "asyncpg"  # 默认异步驱动名


class PgVectorAdapter:
    """实现 pgvector 异步连接串与会话参数适配逻辑。"""

    @property
    def name(self) -> str:
        """返回 pgvector 引擎标识名称。"""
        return "pgvector"

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回匹配的连接串后端名称集合。"""
        return ("pgvector", "postgresql", "postgres")

    @property
    def default_port(self) -> int:
        """返回 pgvector 默认端口号。"""
        return 5432

    @property
    def capabilities(self) -> VectorCapabilities:
        """返回 pgvector 能力声明。"""
        return PGVECTOR_CAPABILITIES

    @property
    def has_sqlalchemy_engine(self) -> bool:
        """声明 pgvector 支持 SQLAlchemy 异步引擎。"""
        return True

    def build_async_url(self, endpoint: VectorEndpoint) -> str:
        """构建带百分比转义凭据的 pgvector 异步连接串。

        Args: endpoint。
        """
        driver = endpoint.driver or _DEFAULT_DRIVER
        user = quote(endpoint.user, safe="")
        password = quote(endpoint.password, safe="")
        return (
            f"postgresql+{driver}://{user}:{password}"
            f"@{endpoint.host}:{endpoint.port}/{endpoint.database}"
        )

    def build_connect_args(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> dict[str, Any]:
        """构建 asyncpg 连接参数及服务端会话变量。

        Args: profile, search_path。
        """
        server_settings = {
            "statement_timeout": str(profile.statement_timeout_ms),
            "lock_timeout": str(profile.lock_timeout_ms),
        }
        if search_path is not None:
            server_settings["search_path"] = search_path
        return {
            "timeout": profile.connect_timeout_s,
            "server_settings": server_settings,
        }

    def session_init_statements(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> tuple[str, ...]:
        """返回建连后额外初始化语句（asyncpg 已通过连接参数设置）。

        Args: profile, search_path。
        """
        del profile, search_path
        return ()
