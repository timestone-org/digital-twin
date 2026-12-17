"""realtime-hub 的配置。继承 lib 的基类，只加本服务字段。

变量名 = `REALTIME_<组>_<键>`。密钥类一律无默认值——缺失即拒绝启动。
"""

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import SettingsConfigDict

from lib.config import HttpAppSettings, PostgresSettings, RedisSettings

SERVICE_NAME = "realtime-hub"
API_PREFIX = "/api/v1/realtime"
INTERNAL_PREFIX = "/internal/v1"
DB_SCHEMA = "realtime"

# 一条推送里最多带几个条目。再多就该由推送方分片——分片是推送方的事
PAYLOAD_ITEM_CEILING = 5000
# 匿名连接存活时长的下限。再短就是每分钟重连一次，而重连要走一次握手
PUBLIC_TTL_FLOOR_S = 60
# HS256 推荐最小密钥长度（字节）
_MIN_JWT_SECRET_BYTES = 32
# 运维在清空或禁用旧密钥时常见的占位写法，统一归为 None 而不作为弱密钥启用
_DISABLED_SECRET_SENTINELS = frozenset({"", "null", "none", "false", "off"})


class MigrationSettings(PostgresSettings):
    """迁移只需要连库这一组。

    ⚠ 刻意**不**继承完整 `Settings`：跑一次建表与 Redis、服务级密钥毫无
    关系，而配置的口径是「缺一个就退出」。让迁移依赖整份配置的后果是——
    任何只配了数据库的场合（CI 的迁移作业、部署时先建表再起服务、本地
    对着空库验可逆性）都会以「Field required」失败，而报出来的字段与建表
    这件事完全对不上号。这条在 opcua-server 上真踩过（#26）。
    """

    model_config = SettingsConfigDict(
        env_prefix="REALTIME_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    postgres_schema: str = DB_SCHEMA


class Settings(HttpAppSettings, PostgresSettings, RedisSettings):
    """进程启动时构造一次并冻结。"""

    model_config = SettingsConfigDict(
        env_prefix="REALTIME_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    app_name: str = SERVICE_NAME
    app_http_port: int = 8000
    postgres_schema: str = DB_SCHEMA

    # 边缘注入的 X-Auth-* 头的签名密钥，与 auth-server 同值。
    # ⚠ 这条回退链必须每个服务都写全：少写一处就是非对称失效——发送端有值、
    # 接收端没有，表现为一律 403，而现象与原因隔得极远。
    edge_signing_secret: SecretStr = Field(min_length=32)
    # /internal/ 的服务级密钥，逐字 compare_digest 比较。未配置一律拒绝。
    edge_service_key: SecretStr = Field(min_length=32)

    # 验 WS 子协议里那枚 access token 的签名。⚠ 必须与 auth-server 同值，
    # 且 issuer 逐字一致——签发方是它，本服务只验不签。
    jwt_secret: SecretStr = Field(min_length=32)
    # 轮换期的旧密钥。关闭占位值统一归为 None，其余旧密钥要求 ≥ 32 字节
    jwt_previous_secret: SecretStr | None = None
    jwt_issuer: str = "auth-server"

    @field_validator("jwt_previous_secret", mode="before")
    @classmethod
    def _validate_previous_secret(cls, value: object) -> object:
        """关闭占位值归为 None，其余旧密钥与主密钥同口径要求 ≥ 32 字节。

        Args: value。
        """
        if value is None:
            return None
        raw = (
            value.get_secret_value() if isinstance(value, SecretStr) else value
        )
        if isinstance(raw, str):
            if raw.strip().lower() in _DISABLED_SECRET_SENTINELS:
                return None
            if len(raw) < _MIN_JWT_SECRET_BYTES:
                raise ValueError(
                    f"旧 JWT 密钥长度不得少于 {_MIN_JWT_SECRET_BYTES} 字节"
                )
        return value

    # 登记主题时回调 auth-server 校验声明的权限码是否存在于目录。
    # ⚠ 不可达时 fail-closed（拒绝登记），理由见 CONTEXT.md §7。
    auth_base_url: str = "http://auth-server:8004"
    auth_timeout_s: float = Field(default=2.0, gt=0)

    # 单条推送的条目上限。超出即拒绝，让推送方去分片。
    max_payload_items: int = Field(default=500, ge=1, le=PAYLOAD_ITEM_CEILING)
    # 跨副本扇出走**一条**频道，主题写在消息里由各副本自己筛。
    # ⚠ 代价认下来：每个副本都会收到全部消息。选它是因为按主题一频道要求
    # 副本随客户端的订阅动态增删频道订阅，而那条路上有一个很难查的竞态——
    # 「订阅频道」与「本地已经有人订这个主题」之间的窗口里发出的消息会静默
    # 丢掉。当前规模下（十几个实例、推送已被合并窗口压过一遍）多收几条远比
    # 那个竞态便宜。真到扛不住时的出路是 psubscribe 按前缀订，仍不必动这里
    # 的消息格式。
    fanout_channel: str = "realtime.fanout"

    # —— 匿名连接（公开链接）—— 口径见 ADR-0021
    # 一条匿名连接最长活多久。到点由复核任务关掉，客户端拿同一枚票据重连，
    # 于是授权被重新验一次。⚠ 不给到期的话，一条连上的匿名连接会一直活到
    # 进程重启，撤回对它永远不生效
    public_grant_ttl_s: int = Field(default=3600, ge=PUBLIC_TTL_FLOOR_S)
    # 匿名连接的复核周期。撤回一枚票据之后，已连着的那些最多这么久被断掉
    public_recheck_interval_s: float = Field(default=15.0, gt=0)
    # 本副本的匿名连接总数上限。⚠ 按副本计：它防的是一枚泄露的票据把单个
    # 副本的连接池吃满，副本之间本来就靠负载均衡分摊
    public_max_connections: int = Field(default=500, ge=1)
    # 同一枚票据的匿名连接数上限
    public_max_connections_per_ticket: int = Field(default=50, ge=1)

    def verification_keys(self) -> tuple[str, ...]:
        """验签用的密钥序列，轮换期两枚都试。"""
        keys = [self.jwt_secret.get_secret_value()]
        if self.jwt_previous_secret is not None:
            keys.append(self.jwt_previous_secret.get_secret_value())
        return tuple(keys)
