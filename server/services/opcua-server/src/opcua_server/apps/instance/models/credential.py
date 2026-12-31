"""定义实例上位机连接凭据表模型。"""

import uuid

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
)
from opcua_server.apps.instance.models.base import Base

_USERNAME_MAX = 128  # 凭据用户名唯一索引最大长度


class Credential(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示单个实例下的上位机访问凭据。"""

    __tablename__ = "opcua_instance_credentials"

    instance_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("opcua.opcua_instances.id", ondelete="CASCADE"),
        nullable=False,
    )
    username: Mapped[str] = mapped_column(
        portable_key_string(_USERNAME_MAX), nullable=False
    )
    hashed_password: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "instance_id",
            "username",
            name="uq_opcua_instance_credentials_instance_id_username",
        ),
        CheckConstraint("length(username) > 0", name="username_nonempty"),
        CheckConstraint(
            "length(hashed_password) > 0", name="hashed_password_nonempty"
        ),
        Index("ix_opcua_instance_credentials_instance_id", "instance_id"),
    )
