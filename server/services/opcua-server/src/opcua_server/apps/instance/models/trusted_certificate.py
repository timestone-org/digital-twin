"""定义实例信任客户端证书白名单表模型。"""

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

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
    utc_datetime,
)
from opcua_server.apps.instance.models.base import Base

_FINGERPRINT_MAX = 128  # 证书指纹唯一索引最大长度


class TrustedCertificate(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示实例信任的客户端证书记录。"""

    __tablename__ = "opcua_instance_trusted_certs"

    instance_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("opcua.opcua_instances.id", ondelete="CASCADE"),
        nullable=False,
    )
    fingerprint: Mapped[str] = mapped_column(
        portable_key_string(_FINGERPRINT_MAX), nullable=False
    )
    subject: Mapped[str] = mapped_column(Text, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(utc_datetime(), nullable=False)
    public_key_pem: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "instance_id",
            "fingerprint",
            name="uq_opcua_instance_trusted_certs_instance_id_fingerprint",
        ),
        CheckConstraint("length(fingerprint) > 0", name="fingerprint_nonempty"),
        CheckConstraint("length(subject) > 0", name="subject_nonempty"),
        CheckConstraint(
            "public_key_pem IS NULL OR public_key_pem NOT LIKE '%PRIVATE KEY%'",
            name="no_private_key",
        ),
        Index("ix_opcua_instance_trusted_certs_instance_id", "instance_id"),
    )
