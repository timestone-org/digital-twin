"""额外组合短时占用已有数字点位唯一键。"""

import sqlalchemy as sa
from alembic import op

revision = "ac_observed_claim_20261213"
down_revision = "ac_workflow_only_20261209"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.add_column(
        "hvac_ac_model_publications",
        sa.Column("writing_until", sa.DateTime(timezone=True), nullable=True),
        schema="platform",
    )
    op.add_column(
        "hvac_ac_model_set_bindings",
        sa.Column("observed_until", sa.DateTime(timezone=True), nullable=True),
        schema="platform",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute(
        "LOCK TABLE platform.hvac_ac_model_set_bindings "
        "IN ACCESS EXCLUSIVE MODE"
    )
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM platform.hvac_ac_model_set_bindings "
            "WHERE observed_until IS NOT NULL)"
        )
    ):
        raise RuntimeError("额外组合尚有临时占用，回退应用时保留扩展列")
    op.drop_column(
        "hvac_ac_model_publications", "writing_until", schema="platform"
    )
    op.drop_column(
        "hvac_ac_model_set_bindings", "observed_until", schema="platform"
    )
