"""模型工件表：训练产物的字节与加载护栏所需的版本信息。"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Integer, LargeBinary, Text
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, portable_uuid
from platform_server.apps.hvac.models.base import Base


class AcModelArtifact(TimestampMixin, Base):
    """记录已封存的模型训练工件及其校验与版本元数据。"""

    __tablename__ = "hvac_ac_model_artifacts"

    model_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        primary_key=True,
    )
    payload: Mapped[bytes] = mapped_column(
        LargeBinary()
        .with_variant(mysql_dialect.LONGBLOB(), "mysql")
        .with_variant(mysql_dialect.LONGBLOB(), "mariadb"),
        nullable=False,
    )
    digest: Mapped[str] = mapped_column(Text, nullable=False)
    format_version: Mapped[int] = mapped_column(Integer, nullable=False)
    sklearn_version: Mapped[str] = mapped_column(Text, nullable=False)

    __table_args__ = (
        CheckConstraint("length(digest) = 64", name="digest_sized"),
        CheckConstraint("format_version >= 1", name="format_version_positive"),
    )
