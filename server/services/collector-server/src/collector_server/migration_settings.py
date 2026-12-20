"""提供采集数据库 schema 与迁移连接配置。"""

from pydantic_settings import SettingsConfigDict

from lib.config import PostgresSettings

DB_SCHEMA = "collect"  # 采集服务数据库 schema 名称


class MigrationSettings(PostgresSettings):
    """定义仅包含数据库连接参数的服务迁移配置。"""

    model_config = SettingsConfigDict(
        env_prefix="COLLECT_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    postgres_schema: str = DB_SCHEMA
