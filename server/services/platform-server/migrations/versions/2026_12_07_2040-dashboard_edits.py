"""扩展大屏局部编辑事务回执表。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "dashboard_edits_20261207"
down_revision = "hvac_prediction_modes_20261206"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.create_table(
        "dashboard_edit_receipts",
        sa.Column("dashboard_id", sa.Uuid(), nullable=False),
        sa.Column("caller_id", sa.Uuid(), nullable=False),
        sa.Column("command_id", sa.Uuid(), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("base_version", sa.Integer(), nullable=False),
        sa.Column("saved_version", sa.Integer(), nullable=False),
        sa.Column("node_ids", postgresql.ARRAY(sa.Uuid()), nullable=False),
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
        sa.PrimaryKeyConstraint(
            "dashboard_id",
            "caller_id",
            "command_id",
            name="pk_dashboard_edit_receipts",
        ),
        sa.ForeignKeyConstraint(
            ["dashboard_id"],
            ["platform.dashboards.id"],
            ondelete="CASCADE",
            name="fk_dashboard_edit_receipts_dashboard_id_dashboards",
        ),
        schema="platform",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.drop_table("dashboard_edit_receipts", schema="platform")
