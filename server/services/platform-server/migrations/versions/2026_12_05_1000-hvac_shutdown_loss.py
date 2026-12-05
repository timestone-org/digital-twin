"""扩展工作流绑定用途以支持首次失标。"""

from alembic import op

revision = "hvac_shutdown_loss_20261205"
down_revision = "workflow_purpose_20261203"
branch_labels = None
depends_on = None

_CHECKS = (
    ("hvac_workflow_bindings", "ck_hvac_workflow_bindings_kind"),
    ("hvac_workflow_combination_bindings", "ck_hvac_workflow_combos_kind"),
)
_PRIOR = "'hvac_startup', 'hvac_shutdown'"


def _replace_checks(kinds: str) -> None:
    """验证新值域再替换两个现有约束。Args: kinds。"""
    for name, current in _CHECKS:
        table = f"platform.{name}"
        candidate = f"{current}_next"
        op.execute(
            f"ALTER TABLE {table} ADD CONSTRAINT {candidate} "
            f"CHECK (kind IN ({kinds})) NOT VALID"
        )
        op.execute(f"ALTER TABLE {table} VALIDATE CONSTRAINT {candidate}")
        op.execute(f"ALTER TABLE {table} DROP CONSTRAINT {current}")
        op.execute(
            f"ALTER TABLE {table} RENAME CONSTRAINT {candidate} TO {current}"
        )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    _replace_checks(f"{_PRIOR}, 'hvac_shutdown_loss'")


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    _replace_checks(_PRIOR)
