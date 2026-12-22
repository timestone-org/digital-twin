"""模板、定时规则、生成任务、审计与第三方连接模型。"""

import uuid
from datetime import datetime
from typing import ClassVar

from sqlalchemy import (
    Boolean,
    ForeignKey,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.report.models.base import Base

_JSON = portable_json()  # 跨方言 JSON 列类型
_CODE_MAX_LENGTH = 64  # 报告模板与连接编码最大长度
_BUCKET_KEY_MAX_LENGTH = 64  # 报告统计周期标识最大长度
_STATUS_MAX_LENGTH = 32  # 报告渲染状态最大长度
_REQUEST_KEY_MAX_LENGTH = 128  # 报告请求幂等键最大长度


class EagerDefaultsMixin:
    """启用服务端默认值即时回读的混入基类。"""

    __mapper_args__: ClassVar[dict[str, object]] = {"eager_defaults": True}


class ReportTemplate(
    EagerDefaultsMixin, UuidPrimaryKeyMixin, TimestampMixin, Base
):
    """带乐观版本的报告模板。"""

    __tablename__ = "report_templates"

    code: Mapped[str] = mapped_column(
        portable_key_string(_CODE_MAX_LENGTH), unique=True, nullable=False
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    granularity: Mapped[str] = mapped_column(Text, nullable=False)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    body_json: Mapped[dict[str, object]] = mapped_column(_JSON, nullable=False)


class ReportSchedule(
    EagerDefaultsMixin, UuidPrimaryKeyMixin, TimestampMixin, Base
):
    """周期触发规则。"""

    __tablename__ = "report_schedules"

    template_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.report_templates.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    granularity: Mapped[str] = mapped_column(Text, nullable=False)
    delay_hours: Mapped[int] = mapped_column(Integer, nullable=False)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    last_run_period: Mapped[str | None] = mapped_column(Text)


class ReportRender(
    EagerDefaultsMixin, UuidPrimaryKeyMixin, TimestampMixin, Base
):
    """不可变模板快照上的一次任务。"""

    __tablename__ = "report_renders"
    __table_args__ = (
        UniqueConstraint(
            "schedule_id", "period", name="uq_report_renders_schedule_period"
        ),
        UniqueConstraint("request_key", name="uq_report_renders_request_key"),
    )

    template_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.report_templates.id", ondelete="RESTRICT"),
        index=True,
    )
    schedule_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.report_schedules.id", ondelete="RESTRICT"),
        index=True,
    )
    period: Mapped[str] = mapped_column(
        portable_key_string(_BUCKET_KEY_MAX_LENGTH), nullable=False
    )
    granularity: Mapped[str] = mapped_column(Text, nullable=False)
    timezone: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False, default="render")
    status: Mapped[str] = mapped_column(
        portable_key_string(_STATUS_MAX_LENGTH),
        nullable=False,
        default="pending",
        index=True,
    )
    snapshot_json: Mapped[dict[str, object]] = mapped_column(
        _JSON, nullable=False
    )
    result_json: Mapped[dict[str, object] | None] = mapped_column(_JSON)
    warnings_json: Mapped[list[str]] = mapped_column(
        _JSON, nullable=False, default=list[str]
    )
    object_key: Mapped[str | None] = mapped_column(Text)
    request_key: Mapped[str | None] = mapped_column(
        portable_key_string(_REQUEST_KEY_MAX_LENGTH)
    )
    request_hash: Mapped[str | None] = mapped_column(Text)
    traceparent: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[str] = mapped_column(Text, nullable=False)
    error: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime | None] = mapped_column(utc_datetime())
    finished_at: Mapped[datetime | None] = mapped_column(utc_datetime())


class ReportAudit(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """报告变更、生成与导出的审计记录。"""

    __tablename__ = "report_audits"

    actor_id: Mapped[str] = mapped_column(Text, nullable=False)
    action: Mapped[str] = mapped_column(Text, nullable=False)
    target_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False, index=True
    )
    trace_id: Mapped[str] = mapped_column(Text, nullable=False)
    before_json: Mapped[dict[str, object] | None] = mapped_column(_JSON)
    after_json: Mapped[dict[str, object] | None] = mapped_column(_JSON)


class ReportApiConnectionRecord(
    EagerDefaultsMixin, UuidPrimaryKeyMixin, TimestampMixin, Base
):
    """在线管理的第三方 HTTP/HTTPS 报告连接。"""

    __tablename__ = "report_api_connections"

    code: Mapped[str] = mapped_column(
        portable_key_string(_CODE_MAX_LENGTH), unique=True, nullable=False
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    base_url: Mapped[str] = mapped_column(Text, nullable=False)
    auth_type: Mapped[str] = mapped_column(Text, nullable=False, default="none")
    auth_header_name: Mapped[str | None] = mapped_column(Text)
    username: Mapped[str | None] = mapped_column(Text)
    credential_enc: Mapped[str | None] = mapped_column(Text)
    headers_json: Mapped[dict[str, str]] = mapped_column(
        _JSON, nullable=False, default=dict[str, str]
    )
    is_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_by: Mapped[str] = mapped_column(Text, nullable=False, default="")
