"""房间表：车间内的一个封闭空间，也是空调互相影响的边界。"""

import uuid
from typing import TYPE_CHECKING

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.hvac.models.base import Base

if TYPE_CHECKING:
    from platform_server.apps.hvac.models.ac_unit import AcUnit
    from platform_server.apps.hvac.models.workshop import Workshop


class Room(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示车间内的房间，作为空调分组与开机预测的最小空间聚合单位。"""

    __tablename__ = "hvac_rooms"

    workshop_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_workshops.id"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(portable_key_string(255), nullable=False)

    workshop: Mapped["Workshop"] = relationship(
        back_populates="rooms", lazy="noload"
    )
    units: Mapped[list["AcUnit"]] = relationship(
        back_populates="room", lazy="noload"
    )

    __table_args__ = (
        UniqueConstraint(
            "workshop_id", "name", name="uq_hvac_rooms_workshop_id_name"
        ),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        Index("ix_hvac_rooms_workshop_id", "workshop_id"),
    )
