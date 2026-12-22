"""运行参数覆盖项 ORM 模型定义。"""

from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, Text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    portable_json,
    portable_key_string,
    text_default,
    utc_datetime,
    utc_now,
)
from platform_server.apps.runtime_params.models.base import Base

_SECTION_MAX_LENGTH = 64  # 分组主键最大长度
_KEY_MAX_LENGTH = 128  # 参数键主键最大长度


class RuntimeParamOverride(Base):
    """运行参数覆盖值记录模型。"""

    __tablename__ = "runtime_param_overrides"

    section: Mapped[str] = mapped_column(
        portable_key_string(_SECTION_MAX_LENGTH), primary_key=True
    )
    # 参数键名
    key: Mapped[str] = mapped_column(
        portable_key_string(_KEY_MAX_LENGTH), primary_key=True
    )
    value_json: Mapped[Any] = mapped_column(portable_json(), nullable=False)
    # 变更前的有效值快照
    previous_value_json: Mapped[Any] = mapped_column(
        portable_json(), nullable=True
    )
    updated_by: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("")
    )
    updated_by_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_by_name_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        utc_datetime(),
        nullable=False,
        server_default=utc_now(),
        onupdate=utc_now(),
    )

    __table_args__ = (
        CheckConstraint("length(section) > 0", name="section_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="length(key) > 0",
                mysql="length(`key`) > 0",
            ),
            name="key_nonempty",
        ),
    )
