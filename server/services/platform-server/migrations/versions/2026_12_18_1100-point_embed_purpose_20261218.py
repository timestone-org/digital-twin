"""放宽模型用途约束以支持点位智能搜索嵌入，并新增点位嵌入状态表。"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "point_embed_purpose_20261218"
down_revision: str | None = "report_conn_idx_20261217"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PURPOSES = (
    "'assistant.chat', 'assistant.vision', 'assistant.summary', "
    "'assistant.embedding', 'knowledge.chat', 'knowledge.embedding', "
    "'knowledge.rerank', 'knowledge.parse', 'knowledge.asr', "
    "'assistant.workflow', 'platform.embedding'"
)
ASSIGNMENTS = "platform.llm_assignments"
PURPOSE_CHECK = "ck_llm_assignments_purpose_known"
NEXT_CHECK = "ck_llm_assignments_purpose_next"
STATES_TABLE = "collect_point_embedding_states"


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


def _state_columns() -> tuple[sa.Column[object], ...]:
    ts_now = sa.func.now()
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("scope", sa.Text(), server_default="default", nullable=False),
        sa.Column("active_signature", sa.Text(), nullable=True),
        sa.Column("active_provider_name", sa.Text(), nullable=True),
        sa.Column("active_model_name", sa.Text(), nullable=True),
        sa.Column("active_dimensions", sa.Integer(), nullable=True),
        sa.Column("active_purpose", sa.Text(), nullable=True),
        sa.Column(
            "rebuild_epoch", sa.Integer(), server_default="0", nullable=False
        ),
        sa.Column(
            "rebuild_requested_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column("rebuild_requested_by", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=ts_now,
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=ts_now,
            nullable=False,
        ),
    )


def _state_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_collect_point_embedding_states"),
        sa.UniqueConstraint(
            "scope", name="uq_collect_point_embedding_states_scope"
        ),
        sa.CheckConstraint(
            "scope = 'default'",
            name="ck_collect_point_embedding_states_scope",
        ),
        sa.CheckConstraint(
            "rebuild_epoch >= 0",
            name="ck_collect_point_embedding_states_epoch",
        ),
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    _replace_purpose_check(PURPOSES)
    op.create_table(
        STATES_TABLE,
        *_state_columns(),
        *_state_constraints(),
        schema="platform",
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    op.drop_table(STATES_TABLE, schema="platform")
    # 已分配点位智能搜索模型时，先由管理端清除分配。约束校验失败会原子拒绝降级。
    _replace_purpose_check(PURPOSES.removesuffix(", 'platform.embedding'"))
