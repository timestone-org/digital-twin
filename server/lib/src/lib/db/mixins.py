"""提供跨方言的主键与 UTC 时间戳通用列混入定义。"""

import uuid
from datetime import datetime
from typing import Any, ClassVar

from sqlalchemy.orm import Mapped, mapped_column

from lib.db.types import portable_uuid, utc_datetime, utc_now
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow


class UuidPrimaryKeyMixin:
    """提供基于 UUIDv7 的可移植主键列混入。"""

    id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), primary_key=True, default=uuid7
    )


class TimestampMixin:
    """提供跨方言的创建与更新 UTC 时间戳列混入。"""

    __mapper_args__: ClassVar[dict[str, Any]] = {"eager_defaults": True}

    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(),
        nullable=False,
        default=utcnow,
        server_default=utc_now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        utc_datetime(),
        nullable=False,
        default=utcnow,
        server_default=utc_now(),
        onupdate=utcnow,
    )
