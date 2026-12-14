"""采集数据库的 schema 和迁移配置。部署镜像无需现场协议驱动。"""

from pydantic_settings import SettingsConfigDict

from lib.config import PostgresSettings

DB_SCHEMA = "collect"


class MigrationSettings(PostgresSettings):
    """迁移只需要连库这一组。

    ⚠ 刻意**不**继承完整 `Settings`：跑一次建表与 Redis、服务级密钥毫无关系，
    而配置的口径是「缺一个就退出」。让迁移依赖整份配置的后果是——任何只配了
    数据库的场合（CI 的迁移作业、部署时先建表再起服务）都会以「Field
    required」失败，而报出来的字段与建表这件事完全对不上号。
    """

    model_config = SettingsConfigDict(
        env_prefix="COLLECT_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    postgres_schema: str = DB_SCHEMA
