"""定义值推送参数变更记录表模型。"""

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, DateTime, Identity, Text, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from opcua_server.apps.instance.models.base import Base


class OpcuaPublishParamChange(Base):
    """表示值推送参数的单次变更记录。"""

    __tablename__ = "opcua_publish_param_changes"

    revision: Mapped[int] = mapped_column(
        BigInteger, Identity(always=True), primary_key=True
    )
    overrides: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    actor_id: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("clock_timestamp()"),
    )
