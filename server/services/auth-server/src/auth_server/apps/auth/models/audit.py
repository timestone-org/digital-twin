"""定义认证与授权操作审计日志数据模型。"""

import uuid
from typing import Any

from sqlalchemy import CheckConstraint, Index, Text
from sqlalchemy.orm import Mapped, mapped_column

from auth_server.apps.auth.models.base import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_uuid,
)


class AuditLog(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一条认证与授权操作审计记录。"""

    __tablename__ = "auth_audit_logs"

    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    actor_username: Mapped[str] = mapped_column(Text, nullable=False)
    action: Mapped[str] = mapped_column(Text, nullable=False)
    target_type: Mapped[str] = mapped_column(Text, nullable=False)
    target_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    before: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    after: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    source_ip: Mapped[str | None] = mapped_column(Text, nullable=True)
    trace_id: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint("length(action) > 0", name="action_nonempty"),
        Index("ix_auth_audit_logs_created_at", "created_at"),
        Index("ix_auth_audit_logs_actor_id", "actor_id"),
    )
