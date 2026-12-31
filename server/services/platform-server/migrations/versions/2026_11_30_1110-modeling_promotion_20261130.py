"""为定时自动换版增加来源时刻与有界的验证快照。"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "modeling_promotion_20261130"
down_revision: str | None = "hvac_training_schedule_20261130"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "modeling_runs"
SCHEMA = "platform"


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.add_column(
        TABLE,
        sa.Column("source_latest_at", sa.DateTime(timezone=True)),
        schema=SCHEMA,
    )
    op.add_column(
        TABLE,
        sa.Column("promotion_validation", postgresql.JSONB()),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.drop_column(TABLE, "promotion_validation", schema=SCHEMA)
    op.drop_column(TABLE, "source_latest_at", schema=SCHEMA)
