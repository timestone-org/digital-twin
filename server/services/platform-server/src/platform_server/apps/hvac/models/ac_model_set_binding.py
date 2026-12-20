"""组合时间点位表：一个服务组合的预测达标分钟数写进哪个数字点位。"""

import uuid
from datetime import datetime

from sqlalchemy import (
    DateTime,
    ForeignKeyConstraint,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from platform_server.apps.hvac.models.base import Base


class AcModelSetBinding(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """记录模型服务组合与 OPC UA 数值点位之间的绑定关系。"""

    __tablename__ = "hvac_ac_model_set_bindings"

    model_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    opcua_instance_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    set_key: Mapped[str] = mapped_column(Text, nullable=False)
    node_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False
    )
    identifier: Mapped[str] = mapped_column(Text, nullable=False)

    observed_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["model_id", "opcua_instance_id"],
            [
                "platform.hvac_ac_model_publications.model_id",
                "platform.hvac_ac_model_publications.opcua_instance_id",
            ],
            ondelete="CASCADE",
            name="fk_hvac_ac_model_set_bindings_publication",
        ),
        UniqueConstraint(
            "model_id",
            "set_key",
            name="uq_hvac_ac_model_set_bindings_model_set",
        ),
        UniqueConstraint(
            "opcua_instance_id",
            "node_id",
            name="uq_hvac_ac_model_set_bindings_node",
        ),
    )
