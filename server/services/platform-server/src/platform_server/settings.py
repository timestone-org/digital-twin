"""platform-server 运行配置定义与校验。"""

import uuid
from functools import cached_property
from typing import Any, Self
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import (
    AnyHttpUrl,
    Field,
    SecretStr,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

from lib.config import (
    HttpAppSettings,
    RedisSettings,
    RelationalDbSettings,
    SqlServerSettings,
    TimeSeriesDbSettings,
    VectorDbSettings,
)
from lib.objectstore import ObjectStoreSettings
from platform_server.apps.compressed_air.config import CompressedAirConfig
from platform_server.apps.report.schemas.api_source import ReportApiConnection

SERVICE_NAME = "platform-server"  # 服务名称
API_PREFIX = "/api/v1/platform"  # 对外 API 路径前缀
INTERNAL_PREFIX = "/internal/v1/platform"  # 内部接口路径前缀
DB_SCHEMA = "platform"  # 默认数据库 schema
ROLE_API = "api"  # API 进程角色标识
ROLE_WORKER = "worker"  # 后台任务角色标识
ROLE_PUBLISHER = "publisher"  # 实时发布角色标识
ROLES = (ROLE_API, ROLE_WORKER, ROLE_PUBLISHER)  # 允许的运行角色集合
PUBLISH_WINDOW_FLOOR_MS = 100  # 发布合并窗口下限毫秒数
LEASE_TTL_FLOOR_S = 5  # 租约存活期下限秒数
PUBLISH_MAX_ITEMS_CEILING = 500  # 单帧发布条目数上限
BDM_KEY_MIN_LENGTH = 32  # 能管密钥最小长度
BDM_KEY_MAX_LENGTH = 256  # 能管密钥最大长度
BDM_CONNECTION_CODE = "bdm"  # 能管默认连接编码
BDM_CONNECTION_NAME = "能管系统"  # 能管默认连接名称
MAX_TCP_PORT = 65535  # TCP 端口号上限


class CollectorDefaults(BaseSettings):
    """采集器与平台共享的默认部署配置。"""

    model_config = SettingsConfigDict(
        env_file=".env", extra="ignore", frozen=True
    )

    flush_interval_ms: int = Field(
        default=300, ge=50, validation_alias="COLLECT_FLUSH_INTERVAL_MS"
    )
    snapshot_ttl_s: int = Field(
        default=60, ge=1, validation_alias="COLLECT_SNAPSHOT_TTL_S"
    )
    heartbeat_interval_s: float = Field(
        default=10.0, gt=0, validation_alias="COLLECT_HEARTBEAT_INTERVAL_S"
    )
    reconnect_max_backoff_s: float = Field(
        default=60.0, gt=0, validation_alias="COLLECT_RECONNECT_MAX_BACKOFF_S"
    )
    plan_refresh_interval_s: float = Field(
        default=30.0, gt=0, validation_alias="COLLECT_PLAN_REFRESH_INTERVAL_S"
    )
    archive_enabled: bool = Field(
        default=True, validation_alias="COLLECT_ARCHIVE_ENABLED"
    )
    archive_flush_ms: int = Field(
        default=5_000, ge=100, validation_alias="COLLECT_ARCHIVE_FLUSH_MS"
    )
    archive_batch_rows: int = Field(
        default=1_000, ge=1, validation_alias="COLLECT_ARCHIVE_BATCH_ROWS"
    )
    archive_stream_maxlen: int = Field(
        default=10_000, ge=1, validation_alias="COLLECT_ARCHIVE_STREAM_MAXLEN"
    )
    archive_buffer_max: int = Field(
        default=200_000, ge=1, validation_alias="COLLECT_ARCHIVE_BUFFER_MAX"
    )


class Settings(
    HttpAppSettings,
    RelationalDbSettings,
    TimeSeriesDbSettings,
    VectorDbSettings,
    RedisSettings,
    SqlServerSettings,
    ObjectStoreSettings,
):
    """平台服务运行时配置。"""

    model_config = SettingsConfigDict(
        env_prefix="PLATFORM_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    def __init__(
        self,
        *,
        _collector_defaults: CollectorDefaults | None = None,
        **values: Any,
    ) -> None:
        """初始化服务配置并加载采集默认配置。

        Args: _collector_defaults, values。
        """
        super().__init__(**values)
        if _collector_defaults is not None:
            object.__setattr__(self, "collector_defaults", _collector_defaults)
        else:
            _ = self.collector_defaults

    @cached_property
    def collector_defaults(self) -> CollectorDefaults:
        """返回采集器共享默认配置。"""
        return CollectorDefaults()

    compressed_air: CompressedAirConfig | None = None
    report_schedule_enabled: bool = False
    modeling_trusted_operator_accounts: tuple[uuid.UUID, ...] = ()
    report_api_connections: list[ReportApiConnection] = Field(
        default_factory=list[ReportApiConnection], max_length=50
    )
    report_http_allowed_origins: str = ""

    def _requires_vector_store(self) -> bool:
        """仅在启用 AI 服务时要求非 PostgreSQL 关系库配置独立向量库。"""
        return self.ai_base_url is not None

    @field_validator("app_role")
    @classmethod
    def _known_role(cls, role: str) -> str:
        """校验运行角色取值是否合法。Args: role。"""
        if role not in ROLES:
            raise ValueError(f"PLATFORM_APP_ROLE 只能是 {'/'.join(ROLES)}")
        return role

    @field_validator("report_api_connections")
    @classmethod
    def _unique_report_connections(
        cls, given: list[ReportApiConnection]
    ) -> list[ReportApiConnection]:
        """校验报告 API 连接编码唯一。Args: given。"""
        if len({item.code for item in given}) != len(given):
            raise ValueError("报告 API 连接编码不能重复")
        return given

    @property
    def report_connections(self) -> tuple[ReportApiConnection, ...]:
        """返回可用报告 API 连接列表。"""
        declared = tuple(self.report_api_connections)
        if (
            not self.bdm_enabled
            or self.bdm_base_url is None
            or self.bdm_api_key is None
            or any(item.code == BDM_CONNECTION_CODE for item in declared)
        ):
            return declared
        return (
            ReportApiConnection(
                code=BDM_CONNECTION_CODE,
                name=BDM_CONNECTION_NAME,
                base_url=self.bdm_base_url,
                headers={"X-API-Key": self.bdm_api_key},
            ),
            *declared,
        )

    app_name: str = SERVICE_NAME
    app_http_port: int = 8005
    db_schema: str = DB_SCHEMA
    timeseries_schema: str = DB_SCHEMA
    vector_schema: str = DB_SCHEMA

    # 边缘身份签名密钥
    edge_signing_secret: SecretStr = Field(min_length=32)
    # 内部服务通信密钥
    edge_service_key: SecretStr = Field(min_length=32)
    # 数据源凭据加密密钥
    collect_credential_secret: SecretStr = Field(min_length=32)
    # AI 服务地址，未配置时禁用 AI 能力
    ai_base_url: AnyHttpUrl | None = None
    # 采集计划变更通知频道
    collect_plan_channel: str = "collect:plan:changed"
    # 地址空间浏览超时秒数
    collect_browse_timeout_s: float = 10.0
    # 子树采集超时秒数
    collect_subtree_timeout_s: float = 15.0
    # 通用采集命令超时秒数
    collect_command_timeout_s: float = 5.0
    # 归档宽表只读连接池大小
    collect_history_pool_size: int = 5
    # 归档查询语句超时毫秒数
    collect_history_statement_timeout_ms: int = 15_000
    # 采集聚合业务时区
    collect_bucket_timezone: str = "Asia/Shanghai"
    # 台账窗口聚合业务时区
    dataset_bucket_timezone: str = "Asia/Shanghai"
    # 台账聚合采集默认开关
    dataset_enabled: bool = False
    dataset_interval_s: float = Field(default=60.0, gt=0)
    # 每拍重算最近已关闭桶数
    dataset_recompute_tail_buckets: int = Field(default=2, ge=0)
    # 单表每拍最大计算桶数
    dataset_max_buckets_per_tick: int = Field(default=240, ge=1)
    # 单表每拍执行超时秒数
    dataset_table_timeout_s: float = Field(default=60.0, gt=0)
    # 台账采集单活租约存活期秒数
    dataset_lease_ttl_s: int = Field(default=180, ge=LEASE_TTL_FLOOR_S)
    # 台账保留期清理默认开关
    dataset_retention_enabled: bool = False
    # 台账保留期清理最小间隔秒数
    dataset_retention_interval_s: float = Field(default=86_400.0, gt=0)
    # 单趟清理最大删除行数预算
    dataset_retention_max_rows_per_run: int = Field(default=200_000, ge=1)
    # 单表清理执行超时秒数
    dataset_retention_table_timeout_s: float = Field(default=300.0, gt=0)
    # 台账保留期清理单活租约存活期秒数
    dataset_retention_lease_ttl_s: int = Field(
        default=90_000, ge=LEASE_TTL_FLOOR_S
    )
    # 实时点位清单与快照批读大小
    collect_live_max_points: int = Field(default=1000, ge=1)
    # 实时点位清单刷新周期秒数
    collect_live_plan_ttl_s: float = Field(default=10.0, gt=0)
    # MCP 业务调用网关地址
    mcp_edge_url: AnyHttpUrl = AnyHttpUrl("http://edge-gateway")
    # 实时推送中心服务地址
    realtime_base_url: str = "http://realtime-hub:8000"
    realtime_timeout_s: float = Field(default=5.0, gt=0)
    # 发布合并窗口毫秒数
    publish_window_ms: int = Field(default=2000, ge=PUBLISH_WINDOW_FLOOR_MS)
    # 单次发布最大条目数
    publish_max_items: int = Field(
        default=200, ge=1, le=PUBLISH_MAX_ITEMS_CEILING
    )
    # 发布单活租约存活期秒数
    publish_lease_ttl_s: int = Field(default=15, ge=LEASE_TTL_FLOOR_S)
    # 主题与大屏对账周期秒数
    publish_reconcile_interval_s: float = Field(default=5.0, gt=0)
    # 订阅关系只读连接池大小
    publish_viewer_pool_size: int = Field(default=2, ge=1)
    # 外部只读数据源业务时区
    acsource_timezone: str = "Asia/Shanghai"
    # 空调实时读数回看窗口分钟数
    acsource_live_lookback_minutes: int = Field(default=15, ge=1, le=120)
    # 开机事件抽取分片流与消费组配置
    acstartup_stream: str = "platform:ac-startup:shards"
    acstartup_group: str = "ac-startup-workers"
    acshutdown_stream: str = "platform:ac-shutdown:shards"
    acshutdown_group: str = "ac-shutdown-workers"
    acstartup_block_ms: int = 5000
    acstartup_claim_idle_ms: int = 360000
    acstartup_prefetch: int = 1
    acstartup_shard_timeout_s: float = 300.0
    acstartup_max_rows: int = 60000
    # 模型压缩流与消费组配置
    assetcompress_stream: str = "platform:asset:compress"
    assetcompress_group: str = "asset-compress-workers"
    assetcompress_node: str = "node"
    assetcompress_script: str = "auto"
    # 是否允许导入并发布 ESM 特效插件
    effect_plugin_esm_enabled: bool = True
    # 空调模型训练流与消费组配置
    acmodel_stream: str = "platform:ac-model:train"
    acmodel_group: str = "ac-model-trainers"
    acmodel_block_ms: int = 5000
    acmodel_claim_idle_ms: int = 1200000
    acmodel_prefetch: int = 1
    acmodel_train_timeout_s: float = 900.0
    # 分析建模运行流与消费组配置
    modeling_stream: str = "platform:modeling:run"
    modeling_group: str = "modeling-runners"
    modeling_block_ms: int = 5000
    modeling_claim_idle_ms: int = 1800000
    modeling_prefetch: int = 1
    modeling_node_timeout_s: float = 300.0
    modeling_stale_minutes: int = 60
    modeling_run_keep_per_pipeline: int = 20
    modeling_run_retention_days: int = 90

    bdm_enabled: bool = False
    bdm_base_url: str | None = None
    bdm_api_key: SecretStr | None = None
    bdm_timezone: str = "Asia/Shanghai"
    bdm_timeout_s: float = Field(default=10.0, gt=0, lt=20)
    bdm_load_timeout_s: float = Field(default=120.0, gt=0, le=240)

    @model_validator(mode="after")
    def validate_bdm(self) -> Self:
        """校验能管外部取数配置完整性与超时边界。"""
        if not self.bdm_enabled:
            return self
        if not self.bdm_base_url or self.bdm_api_key is None:
            raise ValueError(
                "PLATFORM_BDM_BASE_URL / PLATFORM_BDM_API_KEY 必填"
            )
        _validate_bdm_url(self.bdm_base_url)
        key = self.bdm_api_key.get_secret_value()
        if (
            not BDM_KEY_MIN_LENGTH <= len(key) <= BDM_KEY_MAX_LENGTH
            or not key.isascii()
            or not key.isprintable()
            or any(char.isspace() for char in key)
        ):
            raise ValueError(
                "PLATFORM_BDM_API_KEY 须为 32–256 个无空白 ASCII 字符"
            )
        try:
            ZoneInfo(self.bdm_timezone)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("PLATFORM_BDM_TIMEZONE 不是有效时区") from None
        if (
            not self.bdm_timeout_s
            < self.bdm_load_timeout_s
            < self.modeling_node_timeout_s
        ):
            raise ValueError(
                "BDM 单次超时须小于取数总超时，且总超时须小于建模节点超时"
            )
        return self

    @model_validator(mode="after")
    def validate_runtime_budgets(self) -> Self:
        """校验时区配置与下发预算约束。"""
        for env_name, zone in (
            ("PLATFORM_ACSOURCE_TIMEZONE", self.acsource_timezone),
            ("PLATFORM_COLLECT_BUCKET_TIMEZONE", self.collect_bucket_timezone),
            ("PLATFORM_DATASET_BUCKET_TIMEZONE", self.dataset_bucket_timezone),
        ):
            try:
                ZoneInfo(zone)
            except (ZoneInfoNotFoundError, ValueError):
                raise ValueError(f"{env_name} 不是有效时区") from None
        if not (
            self.acpublish_model_timeout_s
            <= self.acpublish_budget_s
            < self.acpublish_interval_s
        ):
            raise ValueError(
                "PLATFORM_ACPUBLISH_MODEL_TIMEOUT_S 须不大于 "
                "PLATFORM_ACPUBLISH_BUDGET_S，且后者须小于 "
                "PLATFORM_ACPUBLISH_INTERVAL_S"
            )
        return self

    # 预测下发服务地址与预算配置
    opcua_base_url: str = "http://opcua-server:8008"
    opcua_timeout_s: float = Field(default=5.0, gt=0)
    acpublish_interval_s: float = Field(default=60.0, gt=0)
    acpublish_budget_s: float = Field(default=45.0, gt=0)
    acpublish_model_timeout_s: float = Field(default=20.0, gt=0)
    acpublish_lease_ttl_s: int = Field(default=180, ge=LEASE_TTL_FLOOR_S)
    # 开机事件每日增量流与调度配置
    acdaily_stream: str = "platform:ac-startup:daily"
    acdaily_group: str = "ac-startup-daily-workers"
    acdaily_block_ms: int = 5000
    acdaily_claim_idle_ms: int = 360000
    acdaily_prefetch: int = 1
    acdaily_timeout_s: float = 300.0
    acdaily_scheduler_interval_s: float = Field(default=60.0, gt=0)
    acdaily_lease_ttl_s: int = Field(default=180, ge=LEASE_TTL_FLOOR_S)


def _validate_bdm_url(value: str) -> None:
    """校验能管服务地址为合法 HTTP(S) origin。Args: value。"""
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        raise ValueError(
            "PLATFORM_BDM_BASE_URL 不是有效 HTTP(S) 地址"
        ) from None
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or parsed.path not in ("", "/")
        or any(char.isspace() for char in value)
        or (port is not None and not 1 <= port <= MAX_TCP_PORT)
    ):
        raise ValueError(
            "PLATFORM_BDM_BASE_URL 只允许 HTTP(S) origin，不含凭据、路径或查询"
        )
