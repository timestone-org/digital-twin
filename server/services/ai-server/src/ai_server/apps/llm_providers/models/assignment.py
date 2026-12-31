"""用途分配表模型，记录各用途指向的供应商及模型。"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Text
from sqlalchemy.orm import Mapped, mapped_column

from ai_server.apps.llm_providers.enums import PURPOSE_CODES, sql_values
from ai_server.apps.llm_providers.models.base import Base
from lib.db import TimestampMixin, portable_key_string, portable_uuid

_PURPOSE_MAX_LENGTH = 64  # 用途主键最大长度


class LlmAssignment(TimestampMixin, Base):
    """用途分配记录，映射单个用途到指定供应商的模型。"""

    __tablename__ = "llm_assignments"

    purpose: Mapped[str] = mapped_column(
        portable_key_string(_PURPOSE_MAX_LENGTH), primary_key=True
    )
    provider_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.llm_providers.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    model_name: Mapped[str] = mapped_column(Text, nullable=False)
    updated_by: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint(
            f"purpose IN ({sql_values(PURPOSE_CODES)})", name="purpose_known"
        ),
        CheckConstraint("length(model_name) > 0", name="model_name_nonempty"),
    )
