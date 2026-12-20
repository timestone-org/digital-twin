"""运行参数覆盖项 ORM 模型定义。"""

from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from platform_server.apps.runtime_params.models.base import Base


class RuntimeParamOverride(Base):
    """运行参数覆盖值记录模型。"""

    __tablename__ = "runtime_param_overrides"

    section: Mapped[str] = mapped_column(Text, primary_key=True)
    # 参数键名
    key: Mapped[str] = mapped_column(Text, primary_key=True)
    value_json: Mapped[Any] = mapped_column(JSONB, nullable=False)
    # 变更前的有效值快照
    previous_value_json: Mapped[Any] = mapped_column(JSONB, nullable=True)
    updated_by: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=""
    )
    updated_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_by_name_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    __table_args__ = (
        CheckConstraint("length(section) > 0", name="section_nonempty"),
        CheckConstraint("length(key) > 0", name="key_nonempty"),
    )
