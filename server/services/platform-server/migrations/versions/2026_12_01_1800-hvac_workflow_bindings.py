"""空调模型可选的分析工作流版本绑定。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "hvac_workflow_bindings_20261201"
down_revision = "model_version_folders_20261201"
branch_labels = None
depends_on = None

_SCHEMA = "platform"
_TABLE = "hvac_workflow_bindings"


def upgrade() -> None:
    """新增绑定，已有空调模型继续走内置路径。"""
    op.execute("SET lock_timeout = '3s'")
    op.create_table(
        _TABLE,
        sa.Column("model_id", UUID(as_uuid=True), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("serial", sa.Text(), nullable=False),
        sa.Column("model_version_id", UUID(as_uuid=True), nullable=False),
        sa.Column("updated_by", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint(
            "model_id", "kind", "serial", name="pk_hvac_workflow_bindings"
        ),
        sa.ForeignKeyConstraint(
            ["model_id"],
            ["platform.hvac_ac_models.id"],
            name="fk_hvac_workflow_bindings_model",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["model_version_id"],
            ["platform.modeling_model_versions.id"],
            name="fk_hvac_workflow_bindings_version",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            "kind IN ('hvac_startup', 'hvac_shutdown')",
            name=op.f("ck_hvac_workflow_bindings_kind"),
        ),
        schema=_SCHEMA,
    )
    op.create_index(
        "ix_hvac_workflow_bindings_version",
        _TABLE,
        ["model_version_id"],
        schema=_SCHEMA,
    )


def downgrade() -> None:
    """移除工作流绑定，保留既有预测工件。"""
    op.execute("SET lock_timeout = '3s'")
    op.drop_table(_TABLE, schema=_SCHEMA)
