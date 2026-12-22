"""定义大屏可恢复版本快照的数据表模型。"""

import uuid
from typing import Any

from sqlalchemy import CheckConstraint, ForeignKey, Index, Integer, String, text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_uuid,
)
from platform_server.apps.dashboard.models.base import EMPTY_JSON, Base

SNAPSHOT_SOURCE_ACTIONS = frozenset(  # 合法的快照来源动作枚举集合
    {
        "manual",
        "pre_edit",
        "pre_layout",
        "pre_update",
        "pre_node_update",
        "pre_restore",
    }
)


class DashboardSnapshot(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """保存大屏某一版本不含凭据与公开票据的完整可恢复文档。"""

    __tablename__ = "dashboard_snapshots"

    dashboard_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.dashboards.id", ondelete="CASCADE"),
        nullable=False,
    )
    row_version: Mapped[int] = mapped_column(Integer, nullable=False)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False)
    source_action: Mapped[str] = mapped_column(String(32), nullable=False)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        portable_uuid(), nullable=True
    )
    node_count: Mapped[int] = mapped_column(Integer, nullable=False)
    binding_count: Mapped[int] = mapped_column(Integer, nullable=False)
    document_json: Mapped[dict[str, Any]] = mapped_column(
        portable_json(), nullable=False, default=dict, server_default=EMPTY_JSON
    )

    __table_args__ = (
        CheckConstraint("row_version >= 1", name="row_version_positive"),
        CheckConstraint("schema_version >= 1", name="schema_version_positive"),
        CheckConstraint(
            "source_action IN ('manual', 'pre_edit', 'pre_layout', "
            "'pre_update', 'pre_node_update', 'pre_restore')",
            name="source_action_known",
        ),
        CheckConstraint("node_count >= 0", name="node_count_nonnegative"),
        CheckConstraint("binding_count >= 0", name="binding_count_nonnegative"),
        Index(
            "ix_dashboard_snapshots_dashboard_created",
            "dashboard_id",
            text("created_at DESC"),
        ),
    )
