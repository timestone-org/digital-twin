"""定义采集配置变更与写值的审计事件 ORM 模型。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql.elements import conv

from lib.db import (
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
    portable_uuid,
    utc_datetime,
    utc_now,
)
from platform_server.apps.collect.models.base import Base

_TARGET_KIND_MAX_LENGTH = 16  # 审计目标类型索引键最大长度


class CollectAuditEvent(UuidPrimaryKeyMixin, Base):
    """采集配置变更与写值的审计事件记录表模型。"""

    __tablename__ = "collect_audit_events"

    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(), server_default=utc_now(), nullable=False
    )
    actor_id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), nullable=False)
    source_ip: Mapped[str | None] = mapped_column(Text)
    trace_id: Mapped[str] = mapped_column(Text, nullable=False)
    target_kind: Mapped[str] = mapped_column(
        portable_key_string(_TARGET_KIND_MAX_LENGTH), nullable=False
    )
    target_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    source_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    event_kind: Mapped[str] = mapped_column(Text, nullable=False)
    intent_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey(
            "platform.collect_audit_events.id",
            name="fk_collect_audit_event_intent",
        ),
    )
    before_json: Mapped[dict[str, object] | None] = mapped_column(
        portable_json(is_none_as_null=True)
    )
    after_json: Mapped[dict[str, object] | None] = mapped_column(
        portable_json(is_none_as_null=True)
    )
    outcome_code: Mapped[int | None] = mapped_column(Integer)

    __table_args__ = (
        UniqueConstraint("intent_id", name="uq_collect_audit_event_intent"),
        CheckConstraint(
            "target_kind IN ('source', 'point')",
            name=conv("ck_collect_audit_target_kind"),
        ),
        CheckConstraint(
            "(event_kind IN ('created', 'updated', 'deleted') "
            "AND intent_id IS NULL) OR "
            "(target_kind = 'point' AND ("
            "(event_kind = 'write_intent' AND intent_id IS NULL) OR "
            "(event_kind IN ('write_confirmed', 'write_rejected', "
            "'write_unconfirmed') AND intent_id IS NOT NULL)))",
            name=conv("ck_collect_audit_event_kind"),
        ),
        Index(
            "ix_collect_audit_events_target",
            "target_kind",
            "target_id",
            "created_at",
            "id",
        ),
    )
