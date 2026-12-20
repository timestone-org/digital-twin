"""定义大屏局部编辑幂等回执的数据表模型。"""

import uuid

from sqlalchemy import ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin
from platform_server.apps.dashboard.models.base import Base


class EditReceipt(TimestampMixin, Base):
    """记录同一账号在一张大屏上提交的局部编辑回执。"""

    __tablename__ = "dashboard_edit_receipts"
    dashboard_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("platform.dashboards.id", ondelete="CASCADE"),
        primary_key=True,
    )
    caller_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True
    )
    command_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True
    )
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    base_version: Mapped[int] = mapped_column(Integer, nullable=False)
    saved_version: Mapped[int] = mapped_column(Integer, nullable=False)
    node_ids: Mapped[list[uuid.UUID]] = mapped_column(
        ARRAY(UUID(as_uuid=True)), nullable=False
    )
