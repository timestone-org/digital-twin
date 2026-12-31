"""模型对外服务的部署、API 密钥与调用记录表定义。

见 docs/MODELING_PLATFORM_DESIGN.md D13。
"""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.modeling.models.base import Base, CreatedAtMixin

CODE_PATTERN = r"^[a-z0-9][a-z0-9-]{1,62}$"  # 部署 URL 段格式

MAX_ROWS_CEILING = 1000  # 单次请求行数上限
MAX_RATE_CEILING = 6000  # 每分钟调用次数上限


class ModelingDeployment(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """一个模型或规则版本对外提供的服务部署。"""

    __tablename__ = "modeling_deployments"

    code: Mapped[str] = mapped_column(portable_key_string(64), nullable=False)
    model_version_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    rule_version_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    revision: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    max_rows_per_call: Mapped[int] = mapped_column(
        Integer, nullable=False, default=200
    )
    rate_limit_per_minute: Mapped[int] = mapped_column(
        Integer, nullable=False, default=60
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)

    @property
    def effective_version_id(self) -> uuid.UUID:
        """部署实际指向的训练或规则版本。"""
        found = self.model_version_id or self.rule_version_id
        if found is None:
            raise ValueError("部署缺少模型版本")
        return found

    __table_args__ = (
        ForeignKeyConstraint(
            ["model_version_id"],
            ["platform.modeling_model_versions.id"],
            name="fk_modeling_deployments_version_id",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["rule_version_id"],
            ["platform.modeling_rule_versions.id"],
            name="fk_modeling_deployments_rule_version_id",
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "(model_version_id IS NULL) <> (rule_version_id IS NULL)",
            name="exactly_one_version",
        ),
        UniqueConstraint("code", name="uq_modeling_deployments_code"),
        CheckConstraint(
            DialectSql(
                postgresql=f"code ~ '{CODE_PATTERN}'",
                mysql=f"REGEXP_LIKE(code, '{CODE_PATTERN}')",
            ),
            name="code_is_a_url_segment",
        ),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            f"max_rows_per_call BETWEEN 1 AND {MAX_ROWS_CEILING}",
            name="max_rows_in_range",
        ),
        CheckConstraint(
            f"rate_limit_per_minute BETWEEN 1 AND {MAX_RATE_CEILING}",
            name="rate_limit_in_range",
        ),
        Index("ix_modeling_deployments_model_version_id", "model_version_id"),
        Index("ix_modeling_deployments_rule_version_id", "rule_version_id"),
    )


class ModelingApiKey(UuidPrimaryKeyMixin, CreatedAtMixin, Base):
    """归属于单个部署的对外调用密钥记录，不保存密钥明文。"""

    __tablename__ = "modeling_api_keys"

    deployment_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    key_prefix: Mapped[str] = mapped_column(Text, nullable=False)
    key_hash: Mapped[str] = mapped_column(
        portable_key_string(64), nullable=False
    )
    expires_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    last_used_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    created_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["deployment_id"],
            ["platform.modeling_deployments.id"],
            name="fk_modeling_api_keys_deployment_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint("key_hash", name="uq_modeling_api_keys_hash"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint("length(key_hash) = 64", name="hash_is_sha256"),
        CheckConstraint("length(key_prefix) > 0", name="prefix_nonempty"),
        Index("ix_modeling_api_keys_deployment_id", "deployment_id"),
    )


class ModelingCallLog(UuidPrimaryKeyMixin, CreatedAtMixin, Base):
    """一次对外部署调用的轻量级记录，不记录入参与出参。"""

    __tablename__ = "modeling_call_logs"

    deployment_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    api_key_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    account_user_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    external_operator_id: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    trace_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    row_count: Mapped[int] = mapped_column(Integer, nullable=False)
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[int] = mapped_column(Integer, nullable=False)
    error_code: Mapped[int | None] = mapped_column(Integer, nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["deployment_id"],
            ["platform.modeling_deployments.id"],
            name="fk_modeling_call_logs_deployment_id",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["api_key_id"],
            ["platform.modeling_api_keys.id"],
            name="fk_modeling_call_logs_api_key_id",
            ondelete="SET NULL",
        ),
        CheckConstraint("row_count >= 0", name="row_count_nonnegative"),
        CheckConstraint("duration_ms >= 0", name="duration_nonnegative"),
        Index(
            "ix_modeling_call_logs_deployment_id_created_at",
            "deployment_id",
            "created_at",
        ),
        Index("ix_modeling_call_logs_api_key_id", "api_key_id"),
    )
