"""定义值推送参数变更记录表模型。"""

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Identity, Text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import clock_default, portable_json, utc_datetime
from opcua_server.apps.instance.models.base import Base


class OpcuaPublishParamChange(Base):
    """表示值推送参数的单次变更记录。"""

    __tablename__ = "opcua_publish_param_changes"

    revision: Mapped[int] = mapped_column(
        BigInteger, Identity(always=True), primary_key=True, autoincrement=True
    )
    overrides: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False
    )
    actor_id: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(),
        nullable=False,
        server_default=clock_default(),
    )
