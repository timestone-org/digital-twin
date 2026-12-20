"""匿名票据授权表 ORM 模型。"""

from sqlalchemy import ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from realtime_hub.apps.channel.models.base import Base
from realtime_hub.apps.channel.models.topic import (
    PUBLISHER_MAX_LENGTH,
    TOPIC_MAX_LENGTH,
)

TICKET_HASH_LENGTH = 64  # 票据指纹固定长度


class PublicGrant(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一条匿名票据指纹对主题的授权记录。"""

    __tablename__ = "public_grant"
    __table_args__ = (
        Index("ix_public_grant_publisher", "publisher"),
        Index("ix_public_grant_topic", "topic"),
    )

    ticket_hash: Mapped[str] = mapped_column(
        String(TICKET_HASH_LENGTH), nullable=False, unique=True
    )
    topic: Mapped[str] = mapped_column(
        String(TOPIC_MAX_LENGTH),
        ForeignKey(
            "topic_declaration.topic",
            ondelete="CASCADE",
            name="fk_public_grant_topic",
        ),
        nullable=False,
    )
    publisher: Mapped[str] = mapped_column(
        String(PUBLISHER_MAX_LENGTH), nullable=False
    )
