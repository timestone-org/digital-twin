"""模型凭据数据表定义（当前仅保留表结构，无读写路径）。"""

import datetime as dt
import uuid

from sqlalchemy import CheckConstraint, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from ai_assistant.apps.credential.enums import (
    AUTH_MODES,
    PROVIDER_KINDS,
    sql_values,
)
from ai_assistant.apps.credential.models.base import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
    utc_datetime,
)

PROVIDER_MAX_LENGTH = 32  # 凭据类型字段最大长度
AUTH_MODE_MAX_LENGTH = 32  # 认证方式字段最大长度
ACCOUNT_MAX_LENGTH = 128  # 账号与计划标签字段最大长度
_PROVIDER_REF_MAX_LENGTH = 128  # 供应商目录引用标识最大长度


class ModelCredential(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """供应商模型账号的登录凭据记录。"""

    __tablename__ = "model_credentials"

    # 凭据接入类型
    provider: Mapped[str] = mapped_column(
        String(PROVIDER_MAX_LENGTH), nullable=False
    )
    # 关联的供应商目录标识
    provider_ref: Mapped[str | None] = mapped_column(
        portable_key_string(_PROVIDER_REF_MAX_LENGTH),
        nullable=True,
        unique=True,
    )
    auth_mode: Mapped[str] = mapped_column(
        String(AUTH_MODE_MAX_LENGTH), nullable=False
    )
    # 加密后的令牌内容
    token_enc: Mapped[str] = mapped_column(Text, nullable=False)
    # 脱敏账号显示标签
    account_label: Mapped[str | None] = mapped_column(
        String(ACCOUNT_MAX_LENGTH), nullable=True
    )
    plan_label: Mapped[str | None] = mapped_column(
        String(ACCOUNT_MAX_LENGTH), nullable=True
    )
    expires_at: Mapped[dt.datetime] = mapped_column(
        utc_datetime(), nullable=False
    )
    last_refresh_at: Mapped[dt.datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    # 最近更新操作者标识
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    # 最近一次刷新失败摘要
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    row_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )

    __table_args__ = (
        CheckConstraint(
            f"provider IN ({sql_values(PROVIDER_KINDS)})",
            name="provider_known",
        ),
        CheckConstraint(
            f"auth_mode IN ({sql_values(AUTH_MODES)})", name="auth_mode_known"
        ),
        CheckConstraint("row_version >= 1", name="row_version_positive"),
    )
