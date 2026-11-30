"""新增空调达标预测定时训练规则。"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "hvac_training_schedule_20261130"
down_revision: str | None = "funasr_catalog_20261130"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "hvac_ac_training_schedules"
SCHEMA = "platform"


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.create_table(
        TABLE,
        sa.Column("model_id", sa.Uuid(), nullable=False),
        sa.Column("is_enabled", sa.Boolean(), nullable=False),
        sa.Column("interval_minutes", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("next_run_at", sa.DateTime(timezone=True)),
        sa.Column("last_run_at", sa.DateTime(timezone=True)),
        sa.Column("last_dispatch_id", sa.Uuid()),
        sa.Column("last_status", sa.Text()),
        sa.Column("last_reason", sa.Text()),
        sa.Column("sample_count", sa.Integer()),
        sa.Column("incumbent_mae", sa.Float()),
        sa.Column("candidate_mae", sa.Float()),
        sa.PrimaryKeyConstraint(
            "model_id", name=op.f("pk_hvac_ac_training_schedules")
        ),
        sa.ForeignKeyConstraint(
            ["model_id"],
            ["platform.hvac_ac_models.id"],
            name=op.f("fk_hvac_ac_training_schedules_model_id_hvac_ac_models"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "interval_minutes BETWEEN 5 AND 525600",
            name=op.f("ck_hvac_ac_training_schedules_interval_valid"),
        ),
        sa.CheckConstraint(
            "revision > 0",
            name=op.f("ck_hvac_ac_training_schedules_revision_positive"),
        ),
        sa.CheckConstraint(
            "NOT is_enabled OR next_run_at IS NOT NULL",
            name=op.f("ck_hvac_ac_training_schedules_enabled_has_due"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_hvac_ac_training_schedules_due",
        TABLE,
        ["next_run_at", "model_id"],
        postgresql_where=sa.text("is_enabled"),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.drop_table(TABLE, schema=SCHEMA)
