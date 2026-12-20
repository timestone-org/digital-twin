"""定义 opcua-server 服务与迁移配置。"""

from pathlib import Path

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import SettingsConfigDict

from lib.config import HttpAppSettings, PostgresSettings, RedisSettings
from opcua_server.apps.instance.endpoint import advertised_hostname

SERVICE_NAME = "opcua-server"  # 服务名称
API_PREFIX = "/api/v1/opcua"  # 对外 HTTP 接口前缀
INTERNAL_PREFIX = "/internal/v1"  # 内部 HTTP 接口前缀
DB_SCHEMA = "opcua"  # 数据库 schema 名称

POOL_PARTS = 2  # 端口池区间端点数量
PORT_MIN = 1  # 最小可用端口号
PORT_MAX = 65535  # 最大可用端口号
PUBLISH_WINDOW_FLOOR_MS = 200  # 推送合并窗口下限（毫秒）
PUBLISH_WINDOW_CEILING_MS = 60_000  # 推送合并窗口上限（毫秒）
PUBLISH_MAX_NODES_CEILING = 500  # 单条推送节点数上限


class MigrationSettings(PostgresSettings):
    """数据库迁移所需的最小配置。"""

    model_config = SettingsConfigDict(
        env_prefix="OPCUA_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    postgres_schema: str = DB_SCHEMA


class Settings(HttpAppSettings, PostgresSettings, RedisSettings):
    """opcua-server 服务运行时配置。"""

    model_config = SettingsConfigDict(
        env_prefix="OPCUA_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    app_name: str = SERVICE_NAME
    app_http_port: int = 8008
    postgres_schema: str = DB_SCHEMA

    edge_signing_secret: SecretStr = Field(min_length=32)
    edge_service_key: SecretStr = Field(min_length=32)

    port_pool: str = "4840-4859"
    advertised_host: str | None = None
    max_instances: int = Field(default=16, ge=1, le=64)

    pki_dir: Path = Path("/var/lib/opcua/pki")
    cert_valid_days: int = Field(default=825, ge=1)

    realtime_base_url: str = "http://realtime-hub:8000"
    realtime_timeout_s: float = Field(default=5.0, gt=0)

    publish_window_ms: int = Field(
        default=1000, ge=PUBLISH_WINDOW_FLOOR_MS, le=PUBLISH_WINDOW_CEILING_MS
    )
    publish_max_nodes: int = Field(
        default=500, ge=1, le=PUBLISH_MAX_NODES_CEILING
    )

    @field_validator("advertised_host")
    @classmethod
    def _advertised_hostname(cls, value: str | None) -> str | None:
        """校验并规范化对外通告主机名。

        Args: value。
        """
        return advertised_hostname(value)

    @field_validator("port_pool")
    @classmethod
    def _pool_is_a_closed_range(cls, value: str) -> str:
        """校验端口池配置为合法闭区间。

        Args: value。
        """
        parts = value.split("-")
        if len(parts) != POOL_PARTS:
            raise ValueError("端口池应为 `<起>-<止>`，如 4840-4859")
        try:
            low, high = int(parts[0]), int(parts[1])
        except ValueError as error:
            raise ValueError("端口池的两端必须是整数") from error
        if not (PORT_MIN <= low <= high <= PORT_MAX):
            raise ValueError(
                f"端口池必须落在 {PORT_MIN}-{PORT_MAX} 且起不大于止"
            )
        return value

    @model_validator(mode="after")
    def _pool_covers_max_instances(self) -> "Settings":
        """校验端口池容量可覆盖最大实例数。"""
        available = len(self.ports())
        if available < self.max_instances:
            raise ValueError(
                f"端口池只有 {available} 个端口，"
                f"少于 max_instances={self.max_instances}"
            )
        return self

    def ports(self) -> tuple[int, ...]:
        """返回端口池内的全部升序端口号。"""
        low, high = (int(part) for part in self.port_pool.split("-"))
        return tuple(range(low, high + 1))
