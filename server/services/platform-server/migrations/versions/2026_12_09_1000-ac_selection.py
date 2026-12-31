"""扩展单机开机择模配置与配对预测表。"""

import sqlalchemy as sa
from alembic import op

revision = "ac_selection_20261209"
down_revision = "hvac_train_workflow_20261208"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    _policies()
    _forecasts()


def _policies() -> None:
    op.create_table(
        "hvac_selection_policies",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "is_enabled", sa.Boolean(), nullable=False, server_default=sa.true()
        ),
        *[
            sa.Column(k, sa.Uuid(), nullable=False)
            for k in (
                "model_id",
                "balanced_id",
                "recent_id",
                "balanced_version",
                "recent_version",
            )
        ],
        *[
            sa.Column(k, sa.DateTime(timezone=True), nullable=False)
            for k in ("balanced_trained_at", "recent_trained_at")
        ],
        sa.Column("serial", sa.Text(), nullable=False),
        sa.Column("fingerprint", sa.Text(), nullable=False),
        *[
            sa.Column(k, sa.Float(), nullable=False)
            for k in ("min_temp", "max_temp", "humidity_limit")
        ],
        sa.PrimaryKeyConstraint("id", name="pk_hvac_selection_policies"),
        sa.UniqueConstraint(
            "model_id", name="uq_hvac_selection_policies_model_id"
        ),
        *[
            sa.ForeignKeyConstraint(
                [k],
                ["platform.hvac_ac_models.id"],
                name=f"fk_hvac_selection_{k}",
                ondelete="CASCADE" if k == "model_id" else "RESTRICT",
            )
            for k in ("model_id", "balanced_id", "recent_id")
        ],
        sa.CheckConstraint(
            "model_id <> balanced_id AND model_id <> recent_id "
            "AND balanced_id <> recent_id",
            name="different_models",
        ),
        schema="platform",
    )


def _forecasts() -> None:
    op.create_table(
        "hvac_selection_forecasts",
        sa.Column("policy_id", sa.Uuid(), nullable=False),
        sa.Column("sampled_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("balanced", sa.Float(), nullable=False),
        sa.Column("recent", sa.Float(), nullable=False),
        sa.PrimaryKeyConstraint(
            "policy_id", "sampled_at", name="pk_hvac_selection_forecasts"
        ),
        sa.ForeignKeyConstraint(
            ["policy_id"],
            ["platform.hvac_selection_policies.id"],
            ondelete="CASCADE",
            name="fk_hvac_selection_forecast_policy",
        ),
        sa.CheckConstraint(
            "source IN ('replay','observed')", name="source_kind"
        ),
        schema="platform",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute(
        "LOCK TABLE platform.hvac_selection_policies IN ACCESS EXCLUSIVE MODE"
    )
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM platform.hvac_selection_policies)"
        )
    ):
        raise RuntimeError("已配置的开机择模应保留数据并回退应用")
    op.drop_table("hvac_selection_forecasts", schema="platform")
    op.drop_table("hvac_selection_policies", schema="platform")
