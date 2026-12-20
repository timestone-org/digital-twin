"""订阅账号登录凭据表模型，记录需要登录认证的供应商登录态。"""

import datetime as dt
import uuid

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from ai_server.apps.llm_providers.enums import AUTH_MODES, sql_values
from ai_server.apps.llm_providers.models.base import Base
from ai_server.apps.llm_providers.models.provider import LlmProvider
from lib.db import TimestampMixin, UuidPrimaryKeyMixin

AUTH_MODE_MAX_LENGTH = 32  # 认证方式字段最大长度
ACCOUNT_MAX_LENGTH = 128  # 账号与套餐标签字段最大长度


class LlmProviderCredential(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """供应商登录凭据记录，每路供应商唯一一条。"""

    __tablename__ = "llm_provider_credentials"

    # 关联的供应商标识
    provider_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey(LlmProvider.id, ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    # 认证方式
    auth_mode: Mapped[str] = mapped_column(
        String(AUTH_MODE_MAX_LENGTH), nullable=False
    )
    # 加密存储的令牌包
    token_enc: Mapped[str] = mapped_column(Text, nullable=False)
    # 脱敏后的账号标识
    account_label: Mapped[str | None] = mapped_column(
        String(ACCOUNT_MAX_LENGTH), nullable=True
    )
    plan_label: Mapped[str | None] = mapped_column(
        String(ACCOUNT_MAX_LENGTH), nullable=True
    )
    expires_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    last_refresh_at: Mapped[dt.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # 最近一次执行登录操作的用户标识
    updated_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 最近一次续期失败的摘要信息
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    row_version: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )

    __table_args__ = (
        CheckConstraint(
            f"auth_mode IN ({sql_values(AUTH_MODES)})", name="auth_mode_known"
        ),
        CheckConstraint("row_version >= 1", name="row_version_positive"),
    )
