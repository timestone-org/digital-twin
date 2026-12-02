"""记录显式复用的空调开机事件批次。"""

import sqlalchemy as sa
from alembic import op

revision: str = "hvac_precomputed_train_20261201"
down_revision: str | None = "hvac_workflow_combos_20261201"
branch_labels: tuple[str, ...] | None = None
depends_on: tuple[str, ...] | None = None


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    op.add_column(
        "hvac_ac_models",
        sa.Column("precomputed_batch_id", sa.Uuid(), nullable=True),
        schema="platform",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.drop_column("hvac_ac_models", "precomputed_batch_id", schema="platform")
