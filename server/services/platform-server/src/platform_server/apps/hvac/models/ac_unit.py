"""空调表：全场每一台空调一行，必定归属某个房间。"""

import uuid
from typing import TYPE_CHECKING

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.hvac.models.base import Base

if TYPE_CHECKING:
    from platform_server.apps.hvac.models.room import Room


class AcUnit(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """描述归属于房间的空调设备及其全场唯一编号。"""

    __tablename__ = "hvac_ac_units"

    room_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_rooms.id"),
        nullable=False,
    )
    serial: Mapped[str] = mapped_column(
        portable_key_string(128), nullable=False
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    winter_policy: Mapped[dict[str, object] | None] = mapped_column(
        portable_json(), nullable=True
    )

    room: Mapped["Room"] = relationship(back_populates="units", lazy="noload")

    __table_args__ = (
        UniqueConstraint("serial", name="uq_hvac_ac_units_serial"),
        CheckConstraint("length(serial) > 0", name="serial_nonempty"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        Index("ix_hvac_ac_units_room_id", "room_id"),
    )
