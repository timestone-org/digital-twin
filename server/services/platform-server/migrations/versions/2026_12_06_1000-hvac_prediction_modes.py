"""扩展空调预测用途与不请求开机训练的状态。"""

import sqlalchemy as sa
from alembic import op

revision = "hvac_prediction_modes_20261206"
down_revision = "hvac_shutdown_loss_20261205"
branch_labels = None
depends_on = None

_TABLE = "platform.hvac_ac_models"
_OLD_STATUSES = "'queued', 'training', 'ready', 'failed'"
_STATUS = "ck_hvac_ac_models_status_known"
_MODE = "ck_hvac_ac_models_prediction_mode_known"
_TRAINING = "ck_hvac_ac_models_startup_training_mode"


def _validated(name: str, condition: str) -> None:
    """添加并验证约束。Args: name, condition。"""
    op.execute(
        f"ALTER TABLE {_TABLE} ADD CONSTRAINT {name} "
        f"CHECK ({condition}) NOT VALID"
    )
    op.execute(f"ALTER TABLE {_TABLE} VALIDATE CONSTRAINT {name}")


def _replace_status(values: str) -> None:
    """验证状态集合后切换约束。Args: values。"""
    candidate = f"{_STATUS}_next"
    _validated(candidate, f"status IN ({values})")
    op.execute(f"ALTER TABLE {_TABLE} DROP CONSTRAINT {_STATUS}")
    op.execute(
        f"ALTER TABLE {_TABLE} RENAME CONSTRAINT {candidate} TO {_STATUS}"
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.add_column(
        "hvac_ac_models",
        sa.Column("prediction_mode", sa.Text(), nullable=True),
        schema="platform",
    )
    _replace_status(f"{_OLD_STATUSES}, 'not_requested'")
    _validated(_MODE, "prediction_mode IN ('startup', 'shutdown', 'both')")
    _validated(
        _TRAINING,
        "(status = 'not_requested') = "
        "(prediction_mode IS NOT DISTINCT FROM 'shutdown')",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    _replace_status(_OLD_STATUSES)
    op.execute(f"ALTER TABLE {_TABLE} DROP CONSTRAINT {_TRAINING}")
    op.execute(f"ALTER TABLE {_TABLE} DROP CONSTRAINT {_MODE}")
    op.drop_column("hvac_ac_models", "prediction_mode", schema="platform")
