"""扩展大屏版本快照表，支持保存前留存与版本恢复。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "dashboard_snapshots_20261222"
down_revision = "ac_shutdown_events_20261221"
branch_labels = None
depends_on = None

_SOURCE_ACTIONS = (
    "'manual', 'pre_edit', 'pre_layout', "
    "'pre_update', 'pre_node_update', 'pre_restore'"
)


def upgrade() -> None:
    """创建大屏可恢复版本快照表与查询索引。"""
    op.execute("SET lock_timeout = '3s'")
    op.create_table(
        "dashboard_snapshots",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("dashboard_id", sa.Uuid(), nullable=False),
        sa.Column("row_version", sa.Integer(), nullable=False),
        sa.Column("schema_version", sa.Integer(), nullable=False),
        sa.Column("source_action", sa.String(32), nullable=False),
        sa.Column("label", sa.String(200), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("node_count", sa.Integer(), nullable=False),
        sa.Column("binding_count", sa.Integer(), nullable=False),
        sa.Column(
            "document_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name="pk_dashboard_snapshots"),
        sa.ForeignKeyConstraint(
            ["dashboard_id"],
            ["platform.dashboards.id"],
            ondelete="CASCADE",
            name="fk_dashboard_snapshots_dashboard_id_dashboards",
        ),
        sa.CheckConstraint(
            "row_version >= 1",
            name="ck_dashboard_snapshots_row_version_positive",
        ),
        sa.CheckConstraint(
            "schema_version >= 1",
            name="ck_dashboard_snapshots_schema_version_positive",
        ),
        sa.CheckConstraint(
            f"source_action IN ({_SOURCE_ACTIONS})",
            name="ck_dashboard_snapshots_source_action_known",
        ),
        sa.CheckConstraint(
            "node_count >= 0",
            name="ck_dashboard_snapshots_node_count_nonnegative",
        ),
        sa.CheckConstraint(
            "binding_count >= 0",
            name="ck_dashboard_snapshots_binding_count_nonnegative",
        ),
        schema="platform",
    )
    op.create_index(
        "ix_dashboard_snapshots_dashboard_created",
        "dashboard_snapshots",
        ["dashboard_id", sa.text("created_at DESC")],
        schema="platform",
    )


def downgrade() -> None:
    """删除大屏版本快照表及其索引。"""
    op.execute("SET lock_timeout = '3s'")
    op.drop_index(
        "ix_dashboard_snapshots_dashboard_created",
        table_name="dashboard_snapshots",
        schema="platform",
    )
    op.drop_table("dashboard_snapshots", schema="platform")
