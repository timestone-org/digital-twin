"""空调预测配置可记录训练工作流及最近一次冻结运行。"""

import sqlalchemy as sa
from alembic import op

revision = "hvac_train_workflow_20261208"
down_revision = "dashboard_edits_20261207"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    for name in (
        "training_pipeline_id",
        "workflow_run_id",
        "workflow_dispatch_id",
    ):
        op.add_column(
            "hvac_ac_models",
            sa.Column(name, sa.Uuid(), nullable=True),
            schema="platform",
        )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("LOCK TABLE platform.hvac_ac_models IN ACCESS EXCLUSIVE MODE")
    used = op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM platform.hvac_ac_models "
            "WHERE training_pipeline_id IS NOT NULL "
            "OR workflow_run_id IS NOT NULL "
            "OR workflow_dispatch_id IS NOT NULL)"
        )
    )
    if used:
        raise RuntimeError("预测配置已使用工作流训练；回退应用时保留训练记录")
    for column in (
        "workflow_dispatch_id",
        "workflow_run_id",
        "training_pipeline_id",
    ):
        op.drop_column("hvac_ac_models", column, schema="platform")
