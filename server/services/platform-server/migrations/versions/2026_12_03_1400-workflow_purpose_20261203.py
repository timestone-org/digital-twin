"""放宽模型用途约束，支持给工作流助手独立分配对话模型。"""

from alembic import op

revision: str = "workflow_purpose_20261203"
down_revision: str | None = "hvac_precomputed_train_20261201"
branch_labels: tuple[str, ...] | None = None
depends_on: tuple[str, ...] | None = None

PURPOSES = (
    "'assistant.chat', 'assistant.vision', 'assistant.summary', "
    "'assistant.embedding', 'knowledge.chat', 'knowledge.embedding', "
    "'knowledge.rerank', 'knowledge.parse', 'knowledge.asr', "
    "'assistant.workflow'"
)
ASSIGNMENTS = "platform.llm_assignments"
PURPOSE_CHECK = "ck_llm_assignments_purpose_known"
NEXT_CHECK = "ck_llm_assignments_purpose_next"


def _replace_purpose_check(purposes: str) -> None:
    """先验证新值域再替换旧约束。Args: purposes。"""
    op.execute(
        f"ALTER TABLE {ASSIGNMENTS} ADD CONSTRAINT {NEXT_CHECK} "
        f"CHECK (purpose IN ({purposes})) NOT VALID"
    )
    op.execute(f"ALTER TABLE {ASSIGNMENTS} VALIDATE CONSTRAINT {NEXT_CHECK}")
    op.execute(f"ALTER TABLE {ASSIGNMENTS} DROP CONSTRAINT {PURPOSE_CHECK}")
    op.execute(
        f"ALTER TABLE {ASSIGNMENTS} RENAME CONSTRAINT {NEXT_CHECK} "
        f"TO {PURPOSE_CHECK}"
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    _replace_purpose_check(PURPOSES)


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    # 已分配工作流模型时，先由管理端清除分配。约束校验失败会原子拒绝降级。
    _replace_purpose_check(PURPOSES.removesuffix(", 'assistant.workflow'"))
