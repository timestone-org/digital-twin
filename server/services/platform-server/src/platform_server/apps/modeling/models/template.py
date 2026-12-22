"""建模模板快照、实例身份与配置审计，见 ADR-0061。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_uuid,
    utc_datetime,
)
from platform_server.apps.modeling.models.base import Base, CreatedAtMixin


class ModelingTemplate(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """一版已发布的流水线快照。"""

    __tablename__ = "modeling_templates"
    pipeline_id: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.modeling_pipelines.id", ondelete="RESTRICT"),
        index=True,
        nullable=True,
    )
    code: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    version: Mapped[int] = mapped_column(Integer)
    graph_json: Mapped[dict[str, Any]] = mapped_column(portable_json())
    is_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[str] = mapped_column(Text)
    created_by_name: Mapped[str] = mapped_column(Text)

    __table_args__ = (
        UniqueConstraint("pipeline_id", "version"),
        CheckConstraint("version > 0", name="version_positive"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(graph_json) = 'object'",
                mysql="JSON_TYPE(graph_json) = 'OBJECT'",
            ),
            name="graph_object",
        ),
    )


class ModelingInstance(TimestampMixin, Base):
    """实例与其执行流水线共用身份；模板固定，参数独立。"""

    __tablename__ = "modeling_instances"
    id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.modeling_pipelines.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    template_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.modeling_templates.id", ondelete="RESTRICT"),
        index=True,
    )
    revision: Mapped[int] = mapped_column(Integer, default=1)
    archived_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    __table_args__ = (
        CheckConstraint("revision > 0", name="revision_positive"),
        Index(
            "ix_modeling_instances_archive_created",
            "archived_at",
            "created_at",
            "id",
        ),
    )


class ModelingConfigurationAudit(UuidPrimaryKeyMixin, CreatedAtMixin, Base):
    """与配置变更同事务保存的审计记录。"""

    __tablename__ = "modeling_configuration_audits"
    actor_id: Mapped[str] = mapped_column(Text)
    source_ip: Mapped[str | None] = mapped_column(Text)
    action: Mapped[str] = mapped_column(Text)
    target_id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), index=True)
    trace_id: Mapped[str] = mapped_column(Text)
    before_json: Mapped[dict[str, Any] | None] = mapped_column(portable_json())
    after_json: Mapped[dict[str, Any] | None] = mapped_column(portable_json())
