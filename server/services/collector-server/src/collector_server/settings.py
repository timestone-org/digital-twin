"""提供采集服务的环境变量配置模型与校验规则。"""

from pathlib import Path
from typing import Self
from urllib.parse import urlsplit

from pydantic import (
    DirectoryPath,
    Field,
    SecretStr,
    field_validator,
    model_validator,
)
from pydantic_settings import SettingsConfigDict

from collector_server.apps.collect.drivers.opcua.security import (
    validate_pki_directory,
)
from collector_server.migration_settings import DB_SCHEMA, MigrationSettings
from collectwire.http import http_origin
from lib.config import (
    HttpAppSettings,
    RedisSettings,
    RelationalDbSettings,
    TimeSeriesDbSettings,
)

__all__ = [
    "API_PREFIX",
    "DB_SCHEMA",
    "ROLE",
    "SERVICE_NAME",
    "MigrationSettings",
    "Settings",
]

SERVICE_NAME = "collector-server"  # 服务标识名称
API_PREFIX = "/api/v1/collector"  # 探针接口路径前缀
ROLE = "collector"  # 服务运行角色名称


class Settings(
    HttpAppSettings, RelationalDbSettings, TimeSeriesDbSettings, RedisSettings
):
    """定义采集服务启动时加载并冻结的配置对象。"""

    model_config = SettingsConfigDict(
        env_prefix="COLLECT_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    app_name: str = SERVICE_NAME
    app_role: str = ROLE
    app_http_port: int = 8007
    db_schema: str = DB_SCHEMA
    timeseries_schema: str = DB_SCHEMA

    # 访问平台内部接口的服务级密钥
    edge_service_key: SecretStr = Field(min_length=32)

    # 采集计划服务地址
    platform_base_url: str = "http://platform-server:8005"
    # 拉取采集计划的请求超时（秒）
    plan_timeout_s: float = Field(default=5.0, gt=0)
    # 定期全量刷新采集计划的间隔（秒）
    plan_refresh_interval_s: float = Field(default=30.0, gt=0)
    plan_channel: str = Field(default="collect:plan:changed", min_length=1)

    # 快照刷新窗口间隔（毫秒）
    flush_interval_ms: int = Field(default=300, ge=50)
    # 快照存活时间（秒）
    snapshot_ttl_s: int = Field(default=60, ge=1)

    # 归档总开关默认值
    archive_enabled: bool = True
    # 归档落库刷新间隔（毫秒）
    archive_flush_ms: int = Field(default=5000, ge=100)
    # 归档缓冲最大行数
    archive_buffer_max: int = Field(default=200_000, ge=1)
    # 单批归档写入行数上限
    archive_batch_rows: int = Field(default=1000, ge=1)
    # 归档流最大条目数
    archive_stream_maxlen: int = Field(default=10_000, ge=1)

    # 命令队列单次等待超时（秒）
    command_block_s: float = Field(default=1.0, gt=0)
    # 命令应答存活时间（秒）
    command_reply_ttl_s: int = Field(default=60, ge=1)

    # 会话重连最大退避时长（秒）
    reconnect_max_backoff_s: float = Field(default=60.0, gt=0)
    # 会话心跳探测周期（秒）
    heartbeat_interval_s: float = Field(default=10.0, gt=0)
    # PLC 全局最大并发请求数
    plc_max_concurrent_requests: int = Field(default=8, ge=1, le=256)
    # PLC 网络请求总开关与允许目标清单
    plc_read_enabled: bool = False
    plc_allowed_endpoints: str = ""
    opcua_pki_dir: DirectoryPath | None = None
    http_read_enabled: bool = False
    http_allowed_endpoints: str = ""
    http_max_concurrent_requests: int = Field(default=8, ge=1, le=256)

    @field_validator("opcua_pki_dir", mode="before")
    @classmethod
    def normalize_opcua_pki(cls, value: object) -> object:
        """将空字符串形式的证书目录配置归一化为空值。Args: value。"""
        return None if value == "" else value

    @field_validator("opcua_pki_dir")
    @classmethod
    def validate_opcua_pki(cls, directory: Path | None) -> Path | None:
        """校验配置的证书目录合法性。Args: directory。"""
        if directory is not None:
            validate_pki_directory(directory)
        return directory

    @model_validator(mode="after")
    def validate_http_access(self) -> Self:
        """校验允许访问的 HTTP origin 列表配置。"""
        targets = [
            target.strip()
            for target in self.http_allowed_endpoints.split(",")
            if target.strip()
        ]
        if self.http_read_enabled and not targets:
            raise ValueError("HTTP 采集启用时必须配置允许的 origin 清单")
        for target in targets:
            http_origin(target)
            endpoint = urlsplit(target)
            if endpoint.path not in ("", "/") or endpoint.query:
                raise ValueError(
                    "HTTP 允许清单仅接受 origin，不含路径和查询参数"
                )
        return self
