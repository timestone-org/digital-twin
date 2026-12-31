"""定义 OPC UA 服务器实例配置表模型。"""

from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_array,
    portable_key_string,
    utc_datetime,
)
from opcua_server.apps.instance.models.base import Base

DESIRED_STATES = ("running", "stopped")  # 允许的期望运行状态

# 支持的安全策略名称
SECURITY_POLICIES = (
    "NoSecurity",
    "Basic256Sha256_Sign",
    "Basic256Sha256_SignAndEncrypt",
    "Aes128Sha256RsaOaep_Sign",
    "Aes128Sha256RsaOaep_SignAndEncrypt",
    "Aes256Sha256RsaPss_Sign",
    "Aes256Sha256RsaPss_SignAndEncrypt",
)

PORT_MIN = 1  # 端口号最小值
PORT_MAX = 65535  # 端口号最大值
_INSTANCE_NAME_MAX = 128  # 实例名唯一索引最大长度
_ENDPOINT_PATH_MAX = 256  # 端点路径最大长度
_DESIRED_STATE_MAX = 16  # 期望状态最大长度

# 安全策略 SQL 字面量集合
_POLICY_LITERALS = ", ".join(f"'{policy}'" for policy in SECURITY_POLICIES)
# 期望状态 SQL 字面量集合
_STATE_LITERALS = ", ".join(f"'{state}'" for state in DESIRED_STATES)


class Instance(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示单个 OPC UA 服务器实例的配置。"""

    __tablename__ = "opcua_instances"

    name: Mapped[str] = mapped_column(
        portable_key_string(_INSTANCE_NAME_MAX), nullable=False
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    endpoint_path: Mapped[str] = mapped_column(
        portable_key_string(_ENDPOINT_PATH_MAX),
        nullable=False,
        server_default=text("'/'"),
    )
    port: Mapped[int] = mapped_column(Integer, nullable=False)
    namespace_uri: Mapped[str] = mapped_column(Text, nullable=False)
    security_policies: Mapped[list[str]] = mapped_column(
        portable_array(Text), nullable=False
    )
    is_anonymous_allowed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    desired_state: Mapped[str] = mapped_column(
        portable_key_string(_DESIRED_STATE_MAX),
        nullable=False,
        server_default=text("'stopped'"),
    )
    has_pending_restart: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    is_autostart: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    certificate_fingerprint: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    certificate_subject: Mapped[str | None] = mapped_column(Text, nullable=True)
    certificate_expires_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )

    __table_args__ = (
        UniqueConstraint("name", name="uq_opcua_instances_name"),
        UniqueConstraint("port", name="uq_opcua_instances_port"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            "length(namespace_uri) > 0", name="namespace_uri_nonempty"
        ),
        CheckConstraint(
            "endpoint_path LIKE '/%'", name="endpoint_path_absolute"
        ),
        CheckConstraint(
            f"port BETWEEN {PORT_MIN} AND {PORT_MAX}", name="port_in_range"
        ),
        CheckConstraint(
            f"desired_state IN ({_STATE_LITERALS})", name="desired_state_valid"
        ),
        CheckConstraint(
            DialectSql(
                postgresql="cardinality(security_policies) > 0",
                mysql="JSON_LENGTH(security_policies) > 0",
            ),
            name="security_policies_nonempty",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"security_policies <@ ARRAY[{_POLICY_LITERALS}]::text[]"
                ),
                mysql="JSON_TYPE(security_policies) = 'ARRAY'",
            ),
            name="security_policies_known",
        ),
    )
