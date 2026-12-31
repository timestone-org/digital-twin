"""层级图服务配置与固定命名。"""

from pydantic import Field, SecretStr
from pydantic_settings import SettingsConfigDict

from lib.config import HttpAppSettings, RedisSettings, RelationalDbSettings

SERVICE_NAME: str = "hierarchy-server"  # 服务名称
API_PREFIX: str = "/api/v1/hierarchy"  # 对外接口路由前缀
DB_SCHEMA: str = "hierarchy"  # 数据库模式名
HTTP_PORT: int = 8010  # 服务监听端口


class MigrationSettings(RelationalDbSettings):
    """迁移连接配置。"""

    model_config = SettingsConfigDict(
        env_prefix="HIERARCHY_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )
    db_schema: str = DB_SCHEMA


class Settings(HttpAppSettings, RelationalDbSettings, RedisSettings):
    """层级图服务进程配置。"""

    model_config = SettingsConfigDict(
        env_prefix="HIERARCHY_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )
    app_name: str = SERVICE_NAME
    app_http_port: int = HTTP_PORT
    db_schema: str = DB_SCHEMA
    edge_signing_secret: SecretStr = Field(min_length=32)
    edge_service_key: SecretStr = Field(min_length=32)
