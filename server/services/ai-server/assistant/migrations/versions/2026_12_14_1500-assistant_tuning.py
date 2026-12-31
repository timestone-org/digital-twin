"""助手运行参数覆盖及操作记录。"""

from alembic import op

revision = "assistant_tuning_20261214"
down_revision = "a37e0f2d9c14"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """只追加变更，重置写入空的覆盖集合。"""
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '30s'")
    op.execute("""
        CREATE TABLE assistant.assistant_runtime_param_changes (
            revision bigint GENERATED ALWAYS AS IDENTITY
                CONSTRAINT pk_assistant_runtime_param_changes PRIMARY KEY,
            overrides jsonb NOT NULL,
            actor_id text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp()
        )
    """)


def downgrade() -> None:
    """只允许移除空表，保留已有变更记录。"""
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '30s'")
    op.execute("""
        LOCK TABLE assistant.assistant_runtime_param_changes
            IN ACCESS EXCLUSIVE MODE
    """)
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (
                SELECT 1 FROM assistant.assistant_runtime_param_changes
            ) THEN
                RAISE EXCEPTION 'runtime parameter history exists';
            END IF;
        END $$;
    """)
    op.drop_table("assistant_runtime_param_changes", schema="assistant")
