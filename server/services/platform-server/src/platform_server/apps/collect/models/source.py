"""定义采集数据源 ORM 模型。"""

from typing import Any

from sqlalchemy import Boolean, CheckConstraint, Integer, Text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
)
from platform_server.apps.collect.models.base import EMPTY_JSON, Base
from platform_server.apps.collect.protocols import (
    PROTOCOLS,
    READ_MODES,
    sql_values,
)

MIN_INTERVAL_MS = 50  # 采样与轮询周期下限（毫秒）
_CODE_MAX_LENGTH = 64  # 数据源编码唯一键最大长度


class CollectSource(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """可连接的采集数据源表模型，code 全局唯一。"""

    __tablename__ = "collect_sources"

    name: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str] = mapped_column(
        portable_key_string(_CODE_MAX_LENGTH), nullable=False, unique=True
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    protocol: Mapped[str] = mapped_column(Text, nullable=False)
    endpoint: Mapped[str] = mapped_column(Text, nullable=False)
    username: Mapped[str | None] = mapped_column(Text, nullable=True)
    credential_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    options_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, default=dict, server_default=EMPTY_JSON
    )
    read_mode: Mapped[str] = mapped_column(Text, nullable=False)
    poll_interval_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)

    __table_args__ = (
        CheckConstraint(
            f"protocol IN ({sql_values(PROTOCOLS)})", name="protocol_known"
        ),
        CheckConstraint(
            f"read_mode IN ({sql_values(READ_MODES)})", name="read_mode_known"
        ),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint("length(endpoint) > 0", name="endpoint_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="length(code) BETWEEN 1 AND 64",
                mysql="char_length(code) BETWEEN 1 AND 64",
            ),
            name="code_sized",
        ),
        CheckConstraint(
            f"poll_interval_ms >= {MIN_INTERVAL_MS}",
            name="poll_interval_sane",
        ),
    )
