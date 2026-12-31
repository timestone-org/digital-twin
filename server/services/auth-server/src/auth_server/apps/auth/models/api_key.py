"""定义第三方系统使用的 API 密钥数据模型。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from auth_server.apps.auth.models.base import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
    utc_datetime,
)

KEY_TAG = "dtk"  # API 密钥前缀标签
PREFIX_LENGTH = 8  # 密钥前缀长度
NAME_MAX_LENGTH = 64  # 密钥名称最大长度
_PREFIX_COLUMN_MAX = 64  # 密钥前缀唯一索引最大长度


class ApiKey(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一条 API 密钥凭据记录。"""

    __tablename__ = "auth_api_keys"

    user_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("auth.auth_users.id", ondelete="CASCADE"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    prefix: Mapped[str] = mapped_column(
        portable_key_string(_PREFIX_COLUMN_MAX), nullable=False
    )
    hashed_secret: Mapped[str] = mapped_column(Text, nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    last_used_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    issued_by: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )

    __table_args__ = (
        UniqueConstraint("prefix", name="uq_auth_api_keys_prefix"),
        Index("ix_auth_api_keys_user_id", "user_id"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint("length(prefix) > 0", name="prefix_nonempty"),
    )

    def is_usable(self, now: datetime) -> bool:
        """判断密钥在指定时刻是否可用（未吊销且未过期）。

        Args: now。
        """
        if self.revoked_at is not None:
            return False
        return self.expires_at is None or self.expires_at > now
