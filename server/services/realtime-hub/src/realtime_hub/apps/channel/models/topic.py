"""主题声明表 ORM 模型。"""

from datetime import datetime

from sqlalchemy import BigInteger, DateTime, String, text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from realtime_hub.apps.channel.models.base import Base

TOPIC_MAX_LENGTH = 200  # 主题名称最大长度
CODE_MAX_LENGTH = 64  # 权限码最大长度
PUBLISHER_MAX_LENGTH = 64  # 推送方名称最大长度


class TopicDeclaration(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一条主题声明及其序号状态记录。"""

    __tablename__ = "topic_declaration"

    topic: Mapped[str] = mapped_column(
        String(TOPIC_MAX_LENGTH), nullable=False, unique=True
    )
    required_code: Mapped[str] = mapped_column(
        String(CODE_MAX_LENGTH), nullable=False
    )
    publisher: Mapped[str] = mapped_column(
        String(PUBLISHER_MAX_LENGTH), nullable=False
    )
    seq: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("0")
    )
    last_published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
