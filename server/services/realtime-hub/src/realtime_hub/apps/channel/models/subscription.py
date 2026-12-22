"""订阅关系表 ORM 模型。"""

import uuid

from sqlalchemy import ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin, portable_uuid
from realtime_hub.apps.channel.models.base import Base
from realtime_hub.apps.channel.models.topic import TOPIC_MAX_LENGTH

REPLICA_MAX_LENGTH = 64  # 副本标识最大长度


class Subscription(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一条连接与主题的订阅关系记录。"""

    __tablename__ = "subscription"
    __table_args__ = (
        UniqueConstraint(
            "connection_id", "topic", name="uq_subscription_connection_topic"
        ),
        Index(
            "ix_subscription_topic",
            "topic",
            postgresql_ops={"topic": "varchar_pattern_ops"},
        ),
        Index("ix_subscription_topic_conn", "topic", "connection_id"),
        Index("ix_subscription_replica", "replica"),
    )

    connection_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    topic: Mapped[str] = mapped_column(
        String(TOPIC_MAX_LENGTH),
        ForeignKey(
            "topic_declaration.topic",
            ondelete="CASCADE",
            name="fk_subscription_topic",
        ),
        nullable=False,
    )
    replica: Mapped[str] = mapped_column(
        String(REPLICA_MAX_LENGTH), nullable=False
    )
