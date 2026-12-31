"""允许以冻结工作流运行作为房间预测配置的训练凭据。"""

from alembic import op

revision = "ac_workflow_only_20261209"
down_revision = "ac_selection_20261209"
branch_labels = None
depends_on = None


def _replace(name: str, check: str) -> None:
    table = "platform.hvac_ac_models"
    original = "ck_hvac_ac_models_" + name
    revised = original + "_new"
    op.execute(
        f"ALTER TABLE {table} ADD CONSTRAINT {revised} "
        f"CHECK ({check}) NOT VALID"
    )
    op.execute(f"ALTER TABLE {table} VALIDATE CONSTRAINT {revised}")
    op.execute(f"ALTER TABLE {table} DROP CONSTRAINT {original}")
    op.execute(f"ALTER TABLE {table} RENAME CONSTRAINT {revised} TO {original}")


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    _replace(
        "ready_is_trained",
        "status <> 'ready' OR (trained_at IS NOT NULL AND "
        "(metrics IS NOT NULL OR workflow_run_id IS NOT NULL))",
    )
    _replace(
        "startup_training_mode",
        "status <> 'not_requested' OR "
        "prediction_mode IS NOT DISTINCT FROM 'shutdown'",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    _replace(
        "ready_is_trained",
        "status <> 'ready' OR (trained_at IS NOT NULL AND metrics IS NOT NULL)",
    )
    _replace(
        "startup_training_mode",
        "(status = 'not_requested') = "
        "(prediction_mode IS NOT DISTINCT FROM 'shutdown')",
    )
