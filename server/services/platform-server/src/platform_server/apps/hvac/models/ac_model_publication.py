"""定义模型预测结果向 OPC UA 实例与区域点位下发的发布配置。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.publications import PUBLISH_STATUS_VALUES


class AcModelPublication(TimestampMixin, Base):
    """记录模型与目标 OPC UA 实例及区域推荐点位的发布配置与最近状态。"""

    __tablename__ = "hvac_ac_model_publications"

    model_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        primary_key=True,
    )
    opcua_instance_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    recommendation_node_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    recommendation_identifier: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    is_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    writing_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_status: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "model_id",
            "opcua_instance_id",
            name="uq_hvac_ac_model_publications_model_instance",
        ),
        UniqueConstraint(
            "opcua_instance_id",
            "recommendation_node_id",
            name="uq_hvac_ac_model_publications_recommendation_node",
        ),
        CheckConstraint(
            f"last_status IS NULL OR last_status IN ({PUBLISH_STATUS_VALUES})",
            name="last_status_known",
        ),
        CheckConstraint(
            "last_status <> 'failed' OR last_error IS NOT NULL",
            name="failed_has_error",
        ),
        CheckConstraint(
            "(recommendation_node_id IS NULL) = "
            "(recommendation_identifier IS NULL)",
            name="recommendation_pair_complete",
        ),
    )
