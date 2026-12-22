"""定义层级图项目与历史版本持久化模型。"""

from uuid import UUID

from pydantic import JsonValue
from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from hierarchy_server.settings import DB_SCHEMA
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    make_declarative_base,
    portable_json,
    portable_uuid,
)

Base = make_declarative_base(DB_SCHEMA)


class Project(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示层级图项目记录。"""

    __tablename__ = "hierarchy_projects"
    __table_args__ = (
        CheckConstraint("revision > 0", name="revision_positive"),
    )
    owner_id: Mapped[UUID] = mapped_column(portable_uuid(), index=True)
    title: Mapped[str] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(Integer)
    node_count: Mapped[int] = mapped_column(Integer)
    document: Mapped[dict[str, JsonValue]] = mapped_column(portable_json())
    creation_hash: Mapped[str] = mapped_column(Text)


class Version(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示层级图项目不可变历史版本快照。"""

    __tablename__ = "hierarchy_versions"
    __table_args__ = (UniqueConstraint("project_id", "revision"),)
    project_id: Mapped[UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("hierarchy.hierarchy_projects.id", ondelete="CASCADE"),
        index=True,
    )
    revision: Mapped[int] = mapped_column(Integer)
    document: Mapped[dict[str, JsonValue]] = mapped_column(portable_json())
